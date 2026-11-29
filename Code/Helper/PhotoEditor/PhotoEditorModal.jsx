/**
 * PhotoEditorModal — a small, deliberately limited editor shown before a
 * picture is sent (feed post, DM, group chat). Crop (free / square) with
 * rotate, pen + highlighter with a few colours and two sizes, undo, and
 * two-finger pinch to zoom while drawing.
 *
 * No new native modules: drawing is react-native-svg, the result is saved
 * with react-native-view-shot, and the saved file goes through the same
 * safeCompressImage step the pickers already use when it is over maxBytes.
 *
 * Every crop/rotate is "baked" into a new picture straight away, so drawing
 * always happens on a plain, un-rotated picture and the final save is simple.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  View,
  Image,
  Text,
  TouchableOpacity,
  PanResponder,
  StyleSheet,
  ActivityIndicator,
  PixelRatio,
  Alert,
  useWindowDimensions,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import Icon from 'react-native-vector-icons/Ionicons';
import { useSafeAreaInsets, initialWindowMetrics } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { safeCompressImage } from '../safeCompressImage';

const COLORS = ['#FF3B30', '#FFCC00', '#34C759', '#0A84FF', '#FFFFFF', '#000000'];
const SIZES = { thin: 4, thick: 10 }; // on-screen px at 1x zoom
const HIGHLIGHT_FACTOR = 2.6;
const HIGHLIGHT_OPACITY = 0.38;
const MAX_ZOOM = 6;
const MAX_OUTPUT_PX = 1440; // longest side of the saved picture
const VB_W = 1000; // stroke coordinate space width (height follows the aspect)
const MIN_CROP = 48;
const HANDLE_HIT = 30;
const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_COMPRESS = { maxWidth: 1024, quality: 0.7, returnableOutputType: 'uri' };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const pathFor = (pts) => {
  if (!pts || pts.length === 0) return '';
  const [x0, y0] = pts[0];
  if (pts.length === 1) return `M${x0} ${y0} L${x0 + 0.01} ${y0 + 0.01}`;
  let d = `M${x0} ${y0}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    d += ` Q${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return `${d} L${lx} ${ly}`;
};

const StrokePaths = React.memo(({ strokes }) =>
  strokes.map((s, i) => (
    <Path
      key={i}
      d={pathFor(s.points)}
      stroke={s.color}
      strokeWidth={s.width}
      strokeOpacity={s.opacity}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  )),
);

// Native modules are loaded on first use, so screens that only import the
// editor (and their tests) don't pay for them.
const fileSize = async (uri) => {
  try {
    const fsMod = require('react-native-fs');
    const RNFS = fsMod.default || fsMod;
    const st = await RNFS.stat(uri.replace('file://', ''));
    return Number(st?.size) || 0;
  } catch {
    return 0;
  }
};

export default function PhotoEditorModal({
  visible,
  uri,
  onCancel,
  onDone,
  maxBytes = DEFAULT_MAX_BYTES,
  compressOptions = DEFAULT_COMPRESS,
}) {
  const { t } = useTranslation();
  // Some apps (MM2) zero the provider's iOS insets for their own navigation,
  // and a Modal is a separate window anyway, so take the larger of the
  // provider value and the device's real insets.
  const ctxInsets = useSafeAreaInsets();
  const devInsets = initialWindowMetrics?.insets;
  const insets = {
    top: Math.max(ctxInsets.top, devInsets?.top || 0),
    bottom: Math.max(ctxInsets.bottom, devInsets?.bottom || 0),
  };
  // Explicit size: inside some Modals a flex:1 root measured 0 high on Android.
  const win = useWindowDimensions();

  // Current picture (after any baked crop/rotate) and the undo history.
  const [img, setImg] = useState(null); // { uri, w, h }
  const [history, setHistory] = useState([]); // previous { uri, w, h }
  const [strokes, setStrokes] = useState([]);
  const [live, setLive] = useState(null); // stroke being drawn
  const [mode, setMode] = useState('draw'); // 'draw' | 'crop'
  const [tool, setTool] = useState('pen'); // 'pen' | 'highlight'
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState('thin');
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState({ s: 1, tx: 0, ty: 0 });
  const [cropAspect, setCropAspect] = useState('free');
  const [crop, setCrop] = useState(null); // display px within the fitted picture
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState(null); // offscreen render job

  const renderRef = useRef(null);
  const jobTimer = useRef(null);

  // Reset whenever a new picture is opened.
  useEffect(() => {
    if (!visible || !uri) return;
    setImg(null);
    setHistory([]);
    setStrokes([]);
    setLive(null);
    setMode('draw');
    setTool('pen');
    setZoom({ s: 1, tx: 0, ty: 0 });
    setCrop(null);
    setBusy(false);
    Image.getSize(
      uri,
      (w, h) => setImg({ uri, w, h }),
      () => setImg({ uri, w: 1000, h: 1000 }),
    );
  }, [visible, uri]);

  // Fitted display size of the picture inside the stage.
  const fit = useMemo(() => {
    if (!img || !stage.w || !stage.h) return null;
    // 40dp keeps crop corners clear of Android's edge back-swipe.
    const pad = mode === 'crop' ? 40 : 0;
    const k = Math.min((stage.w - pad * 2) / img.w, (stage.h - pad * 2) / img.h);
    const w = img.w * k;
    const h = img.h * k;
    return { w, h, x: (stage.w - w) / 2, y: (stage.h - h) / 2 };
  }, [img, stage, mode]);

  const vbH = img ? (VB_W * img.h) / img.w : VB_W;

  // ── Offscreen render (bake) ──────────────────────────────────────────────
  // job: { src:{uri,w,h}, rot, crop:{x,y,w,h} (0..1 of rotated frame), strokes, vbH, resolve, reject }
  const render = useCallback(
    (spec) =>
      new Promise((resolve, reject) => {
        setJob({ ...spec, resolve, reject, key: Date.now() });
      }),
    [],
  );

  const jobLayout = useMemo(() => {
    if (!job) return null;
    const { src, rot, crop: c } = job;
    const rotW = rot % 180 ? src.h : src.w;
    const rotH = rot % 180 ? src.w : src.h;
    const cropPxW = c.w * rotW;
    const cropPxH = c.h * rotH;
    const k = Math.min(1, MAX_OUTPUT_PX / Math.max(cropPxW, cropPxH));
    const outW = Math.max(1, Math.round(cropPxW * k));
    const outH = Math.max(1, Math.round(cropPxH * k));
    const pr = PixelRatio.get();
    const d = k / pr; // source px -> dp
    return {
      outW,
      outH,
      boxW: outW / pr,
      boxH: outH / pr,
      frame: { left: -c.x * rotW * d, top: -c.y * rotH * d, width: rotW * d, height: rotH * d },
      image: {
        width: src.w * d,
        height: src.h * d,
        left: (rotW * d - src.w * d) / 2,
        top: (rotH * d - src.h * d) / 2,
        transform: [{ rotate: `${rot}deg` }],
      },
    };
  }, [job]);

  const finishJob = useCallback(async () => {
    const current = job;
    if (!current || !jobLayout) return;
    clearTimeout(jobTimer.current);
    try {
      // Give the SVG layer a frame to draw before the snapshot.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
      const { captureRef } = require('react-native-view-shot');
      // No width/height here: the view is laid out at outW x outH pixels
      // already. (iOS reads those options as points and multiplies them by
      // the screen scale, which made a 3x larger picture.)
      const out = await captureRef(renderRef, {
        format: 'jpg',
        quality: 0.9,
        result: 'tmpfile',
      });
      const fileUri = out.startsWith('file://') ? out : `file://${out}`;
      current.resolve({ uri: fileUri, w: jobLayout.outW, h: jobLayout.outH });
    } catch (e) {
      current.reject(e);
    } finally {
      setJob(null);
    }
  }, [job, jobLayout]);

  useEffect(() => {
    if (!job) return undefined;
    jobTimer.current = setTimeout(() => {
      job.reject(new Error('render timeout'));
      setJob(null);
    }, 8000);
    return () => clearTimeout(jobTimer.current);
  }, [job]);

  const bakeStrokes = useCallback(async () => {
    if (!img || strokes.length === 0) return img;
    const next = await render({ src: img, rot: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, strokes, vbH });
    return next;
  }, [img, strokes, render, vbH]);

  const fail = useCallback(() => {
    Alert.alert(t('photo_editor.error_title'), t('photo_editor.save_failed'));
  }, [t]);

  // ── Draw-mode gestures: one finger draws, two fingers zoom/pan ──────────
  const g = useRef({ kind: null, pts: [], pinch: null }).current;
  const live$ = useRef({ zoom, fit, tool, color, size, vbH });
  live$.current = { zoom, fit, tool, color, size, vbH };

  const toContent = (x, y) => {
    const { zoom: z, fit: f, vbH: vh } = live$.current;
    const cx = f.x + f.w / 2 + z.tx;
    const cy = f.y + f.h / 2 + z.ty;
    const ux = (x - cx) / z.s + f.w / 2;
    const uy = (y - cy) / z.s + f.h / 2;
    return [(ux / f.w) * VB_W, (uy / f.h) * vh];
  };

  const drawResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          if (!live$.current.fit) return;
          const touches = e.nativeEvent.touches || [];
          if (touches.length >= 2) {
            g.kind = 'pinch';
            g.pinch = null;
            return;
          }
          const { locationX, locationY } = e.nativeEvent;
          g.kind = 'draw';
          g.pts = [toContent(locationX, locationY)];
          const { tool: tl, color: c, size: sz, zoom: z, fit: f } = live$.current;
          const base = SIZES[sz] * (tl === 'highlight' ? HIGHLIGHT_FACTOR : 1);
          g.style = {
            color: c,
            width: (base * (VB_W / f.w)) / z.s,
            opacity: tl === 'highlight' ? HIGHLIGHT_OPACITY : 1,
          };
          setLive({ ...g.style, points: g.pts });
        },
        onPanResponderMove: (e) => {
          const f = live$.current.fit;
          if (!f) return;
          const touches = e.nativeEvent.touches || [];
          if (touches.length >= 2) {
            if (g.kind === 'draw') setLive(null); // a second finger means zoom, not a line
            g.kind = 'pinch';
            const [a, b] = touches;
            const mx = (a.locationX + b.locationX) / 2;
            const my = (a.locationY + b.locationY) / 2;
            const dist = Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY) || 1;
            const z = live$.current.zoom;
            if (!g.pinch) {
              g.pinch = { dist, mx, my, s: z.s, tx: z.tx, ty: z.ty };
              return;
            }
            const p = g.pinch;
            const s = clamp((p.s * dist) / p.dist, 1, MAX_ZOOM);
            const c0x = f.x + f.w / 2;
            const c0y = f.y + f.h / 2;
            const qx = (p.mx - c0x - p.tx) / p.s;
            const qy = (p.my - c0y - p.ty) / p.s;
            const limX = ((s - 1) * f.w) / 2 + 40;
            const limY = ((s - 1) * f.h) / 2 + 40;
            const tx = s === 1 ? 0 : clamp(mx - c0x - s * qx, -limX, limX);
            const ty = s === 1 ? 0 : clamp(my - c0y - s * qy, -limY, limY);
            setZoom({ s, tx, ty });
            return;
          }
          if (g.kind !== 'draw') return;
          const { locationX, locationY } = e.nativeEvent;
          const pt = toContent(locationX, locationY);
          const last = g.pts[g.pts.length - 1];
          if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 1.5 / live$.current.zoom.s) return;
          g.pts = [...g.pts, pt];
          setLive({ ...g.style, points: g.pts });
        },
        onPanResponderRelease: () => {
          if (g.kind === 'draw' && g.pts.length > 0) {
            const stroke = { ...g.style, points: g.pts };
            setStrokes((prev) => [...prev, stroke]);
          }
          g.kind = null;
          g.pts = [];
          g.pinch = null;
          setLive(null);
        },
        onPanResponderTerminate: () => {
          g.kind = null;
          g.pts = [];
          g.pinch = null;
          setLive(null);
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── Crop-mode gestures: drag a corner to resize, drag inside to move ────
  const cropRef = useRef({ crop, fit, cropAspect });
  cropRef.current = { crop, fit, cropAspect };
  const cg = useRef({ kind: null, start: null }).current;

  const cropResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const { crop: c, fit: f } = cropRef.current;
          if (!c || !f) return;
          const x = e.nativeEvent.locationX - f.x;
          const y = e.nativeEvent.locationY - f.y;
          const corners = {
            tl: [c.x, c.y],
            tr: [c.x + c.w, c.y],
            bl: [c.x, c.y + c.h],
            br: [c.x + c.w, c.y + c.h],
          };
          cg.kind = null;
          Object.keys(corners).forEach((k) => {
            const [hx, hy] = corners[k];
            if (!cg.kind && Math.abs(x - hx) < HANDLE_HIT && Math.abs(y - hy) < HANDLE_HIT) cg.kind = k;
          });
          if (!cg.kind && x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h) cg.kind = 'move';
          cg.start = { ...c };
        },
        onPanResponderMove: (_e, gs) => {
          const { fit: f, cropAspect: asp } = cropRef.current;
          if (!cg.kind || !f) return;
          const s = cg.start;
          const { dx, dy } = gs;
          if (cg.kind === 'move') {
            setCrop({
              ...s,
              x: clamp(s.x + dx, 0, f.w - s.w),
              y: clamp(s.y + dy, 0, f.h - s.h),
            });
            return;
          }
          let x1 = s.x;
          let y1 = s.y;
          let x2 = s.x + s.w;
          let y2 = s.y + s.h;
          if (cg.kind.includes('l')) x1 = clamp(s.x + dx, 0, x2 - MIN_CROP);
          if (cg.kind.includes('r')) x2 = clamp(s.x + s.w + dx, x1 + MIN_CROP, f.w);
          if (cg.kind.includes('t')) y1 = clamp(s.y + dy, 0, y2 - MIN_CROP);
          if (cg.kind.includes('b')) y2 = clamp(s.y + s.h + dy, y1 + MIN_CROP, f.h);
          if (asp === 'square') {
            // Keep it square: the side follows the larger drag, limited by the
            // room left on the fixed (opposite) corner's side.
            const ax = cg.kind.includes('l') ? s.x + s.w : s.x;
            const ay = cg.kind.includes('t') ? s.y + s.h : s.y;
            const roomX = cg.kind.includes('l') ? ax : f.w - ax;
            const roomY = cg.kind.includes('t') ? ay : f.h - ay;
            const side = clamp(Math.max(x2 - x1, y2 - y1), MIN_CROP, Math.min(roomX, roomY));
            x1 = cg.kind.includes('l') ? ax - side : ax;
            y1 = cg.kind.includes('t') ? ay - side : ay;
            x2 = x1 + side;
            y2 = y1 + side;
          }
          setCrop({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
        },
        onPanResponderRelease: () => {
          cg.kind = null;
        },
        onPanResponderTerminate: () => {
          cg.kind = null;
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const squareCrop = (f) => {
    const side = Math.min(f.w, f.h);
    return { x: (f.w - side) / 2, y: (f.h - side) / 2, w: side, h: side };
  };

  // Crop rect needs the crop-mode fit (with padding), so set it once fit exists.
  useEffect(() => {
    if (mode !== 'crop' || !fit || crop) return;
    setCrop(cropAspect === 'square' ? squareCrop(fit) : { x: 0, y: 0, w: fit.w, h: fit.h });
  }, [mode, fit, crop, cropAspect]);

  // ── Actions ──────────────────────────────────────────────────────────────
  const pushImage = useCallback(
    (next) => {
      setHistory((h) => [...h, img]);
      setImg(next);
      setStrokes([]);
      setZoom({ s: 1, tx: 0, ty: 0 });
    },
    [img],
  );

  const enterCrop = useCallback(async () => {
    if (busy || !img) return;
    if (strokes.length > 0) {
      setBusy(true);
      try {
        const baked = await bakeStrokes();
        pushImage(baked);
      } catch {
        setBusy(false);
        fail();
        return;
      }
      setBusy(false);
    }
    setCrop(null);
    setZoom({ s: 1, tx: 0, ty: 0 });
    setMode('crop');
  }, [busy, img, strokes.length, bakeStrokes, pushImage, fail]);

  const rotate = useCallback(async () => {
    if (busy || !img) return;
    setBusy(true);
    try {
      const next = await render({ src: img, rot: 90, crop: { x: 0, y: 0, w: 1, h: 1 }, strokes: [], vbH });
      pushImage(next);
      setCrop(null);
    } catch {
      fail();
    }
    setBusy(false);
  }, [busy, img, render, vbH, pushImage, fail]);

  const applyCrop = useCallback(async () => {
    if (busy || !img || !crop || !fit) return;
    const n = { x: crop.x / fit.w, y: crop.y / fit.h, w: crop.w / fit.w, h: crop.h / fit.h };
    const full = n.x < 0.005 && n.y < 0.005 && n.w > 0.99 && n.h > 0.99;
    if (full) {
      setMode('draw');
      return;
    }
    setBusy(true);
    try {
      const next = await render({ src: img, rot: 0, crop: n, strokes: [], vbH });
      pushImage(next);
      setMode('draw');
    } catch {
      fail();
    }
    setBusy(false);
  }, [busy, img, crop, fit, render, vbH, pushImage, fail]);

  const setAspect = useCallback(
    (a) => {
      setCropAspect(a);
      if (fit) setCrop(a === 'square' ? squareCrop(fit) : { x: 0, y: 0, w: fit.w, h: fit.h });
    },
    [fit],
  );

  const undo = useCallback(() => {
    if (busy) return;
    if (strokes.length > 0) {
      setStrokes((s) => s.slice(0, -1));
      return;
    }
    if (history.length > 0) {
      setImg(history[history.length - 1]);
      setHistory((h) => h.slice(0, -1));
      setZoom({ s: 1, tx: 0, ty: 0 });
      setCrop(null);
    }
  }, [busy, strokes.length, history]);

  const edited = history.length > 0 || strokes.length > 0;

  const cancel = useCallback(() => {
    if (busy) return;
    if (!edited) {
      onCancel?.();
      return;
    }
    Alert.alert(t('photo_editor.discard_title'), '', [
      { text: t('photo_editor.keep_editing'), style: 'cancel' },
      { text: t('photo_editor.discard'), style: 'destructive', onPress: () => onCancel?.() },
    ]);
  }, [busy, edited, onCancel, t]);

  const done = useCallback(async () => {
    if (busy || !img) return;
    if (!edited) {
      onDone?.(uri);
      return;
    }
    setBusy(true);
    try {
      const finalImg = strokes.length > 0 ? await bakeStrokes() : img;
      let out = finalImg.uri;
      // Same limit as the pickers: shrink with the same settings when too big.
      if ((await fileSize(out)) > maxBytes) {
        const r = await safeCompressImage(out, compressOptions);
        out = r?.uri || out;
      }
      setBusy(false);
      onDone?.(out);
    } catch {
      setBusy(false);
      fail();
    }
  }, [busy, img, edited, uri, strokes.length, bakeStrokes, maxBytes, compressOptions, onDone, fail]);

  // ── Render ───────────────────────────────────────────────────────────────
  const canUndo = strokes.length > 0 || history.length > 0;
  const zoomed = zoom.s > 1.01;

  const pictureLayer = (f) => (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: f.x,
        top: f.y,
        width: f.w,
        height: f.h,
        transform: mode === 'draw' ? [{ translateX: zoom.tx }, { translateY: zoom.ty }, { scale: zoom.s }] : [],
      }}
    >
      <Image source={{ uri: img.uri }} style={StyleSheet.absoluteFill} resizeMode="stretch" fadeDuration={0} />
      {mode === 'draw' && (
        <Svg
          style={StyleSheet.absoluteFill}
          viewBox={`0 0 ${VB_W} ${vbH}`}
          preserveAspectRatio="none"
        >
          <StrokePaths strokes={strokes} />
          {live ? <StrokePaths strokes={[live]} /> : null}
        </Svg>
      )}
    </View>
  );

  const cropOverlay = (f) =>
    crop ? (
      <View pointerEvents="none" style={{ position: 'absolute', left: f.x, top: f.y, width: f.w, height: f.h }}>
        {/* dim outside the crop */}
        <View style={[styles.dim, { left: 0, top: 0, width: f.w, height: crop.y }]} />
        <View style={[styles.dim, { left: 0, top: crop.y + crop.h, width: f.w, height: f.h - crop.y - crop.h }]} />
        <View style={[styles.dim, { left: 0, top: crop.y, width: crop.x, height: crop.h }]} />
        <View style={[styles.dim, { left: crop.x + crop.w, top: crop.y, width: f.w - crop.x - crop.w, height: crop.h }]} />
        <View style={[styles.cropBox, { left: crop.x, top: crop.y, width: crop.w, height: crop.h }]}>
          <View style={[styles.corner, styles.cTL]} />
          <View style={[styles.corner, styles.cTR]} />
          <View style={[styles.corner, styles.cBL]} />
          <View style={[styles.corner, styles.cBR]} />
        </View>
      </View>
    ) : null;

  return (
    <Modal visible={!!visible} animationType="slide" onRequestClose={cancel} statusBarTranslucent>
      <View style={[styles.root, { width: win.width, height: win.height }]}>
        {/* Offscreen renderer, hidden under the editor UI. */}
        {job && jobLayout ? (
          <View
            ref={renderRef}
            collapsable={false}
            style={{ position: 'absolute', left: 0, top: 0, width: jobLayout.boxW, height: jobLayout.boxH, overflow: 'hidden', backgroundColor: '#000' }}
          >
            <View style={[{ position: 'absolute' }, jobLayout.frame]}>
              <Image
                key={job.key}
                source={{ uri: job.src.uri }}
                style={[{ position: 'absolute' }, jobLayout.image]}
                resizeMode="stretch"
                fadeDuration={0} // Android fades images in; the snapshot must not catch it half-faded
                onLoad={finishJob}
                onError={() => {
                  job.reject(new Error('image load failed'));
                  setJob(null);
                }}
              />
            </View>
            {job.strokes?.length ? (
              <Svg style={StyleSheet.absoluteFill} viewBox={`0 0 ${VB_W} ${job.vbH}`} preserveAspectRatio="none">
                <StrokePaths strokes={job.strokes} />
              </Svg>
            ) : null}
          </View>
        ) : null}

        <View style={[styles.ui, { width: win.width, height: win.height, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) + 4 }]}>
          {/* Top bar */}
          <View style={styles.topBar}>
            <TouchableOpacity onPress={cancel} style={styles.topBtn} accessibilityLabel={t('photo_editor.cancel')}>
              <Icon name="close" size={24} color="#fff" />
            </TouchableOpacity>
            <View style={styles.topMid}>
              {mode === 'draw' ? (
                <>
                  <TouchableOpacity onPress={undo} disabled={!canUndo} style={[styles.topBtn, !canUndo && styles.off]} accessibilityLabel={t('photo_editor.undo')}>
                    <Icon name="arrow-undo" size={21} color="#fff" />
                  </TouchableOpacity>
                  {zoomed && (
                    <TouchableOpacity onPress={() => setZoom({ s: 1, tx: 0, ty: 0 })} style={styles.pill}>
                      <Icon name="contract-outline" size={14} color="#fff" />
                      <Text style={styles.pillText}>{t('photo_editor.fit')}</Text>
                    </TouchableOpacity>
                  )}
                </>
              ) : null}
            </View>
            {mode === 'draw' ? (
              <TouchableOpacity onPress={done} style={styles.doneBtn} disabled={busy}>
                <Text style={styles.doneText}>{t('photo_editor.done')}</Text>
              </TouchableOpacity>
            ) : (
              <View style={styles.topBtn} />
            )}
          </View>

          {/* Stage */}
          <View
            style={styles.stage}
            onLayout={(e) => setStage({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
            {...(mode === 'draw' ? drawResponder.panHandlers : cropResponder.panHandlers)}
          >
            {img && fit ? (
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                {pictureLayer(fit)}
                {mode === 'crop' && cropOverlay(fit)}
              </View>
            ) : (
              <ActivityIndicator color="#fff" style={styles.center} />
            )}
            {busy && (
              <View style={styles.busy} pointerEvents="none">
                <ActivityIndicator color="#fff" size="large" />
              </View>
            )}
          </View>

          {/* Bottom tools */}
          {mode === 'draw' ? (
            <View style={styles.tools}>
              <View style={styles.row}>
                {COLORS.map((c) => (
                  <TouchableOpacity
                    key={c}
                    onPress={() => setColor(c)}
                    style={[styles.swatchWrap, color === c && styles.swatchOn]}
                    hitSlop={4}
                  >
                    <View style={[styles.swatch, { backgroundColor: c }]} />
                  </TouchableOpacity>
                ))}
                <View style={styles.sep} />
                <TouchableOpacity onPress={() => setSize('thin')} style={[styles.sizeBtn, size === 'thin' && styles.toolOn]} accessibilityLabel={t('photo_editor.thin')}>
                  <View style={[styles.sizeDot, { width: 6, height: 6 }]} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setSize('thick')} style={[styles.sizeBtn, size === 'thick' && styles.toolOn]} accessibilityLabel={t('photo_editor.thick')}>
                  <View style={[styles.sizeDot, { width: 13, height: 13 }]} />
                </TouchableOpacity>
              </View>
              <View style={styles.row}>
                <ToolButton icon="crop" label={t('photo_editor.crop')} onPress={enterCrop} />
                <ToolButton icon="brush" label={t('photo_editor.pen')} on={tool === 'pen'} onPress={() => setTool('pen')} />
                <ToolButton icon="color-wand-outline" label={t('photo_editor.highlight')} on={tool === 'highlight'} onPress={() => setTool('highlight')} />
              </View>
              <Text style={styles.hint} numberOfLines={1}>{t('photo_editor.zoom_hint')}</Text>
            </View>
          ) : (
            <View style={styles.tools}>
              <View style={styles.row}>
                <ToolButton icon="scan-outline" label={t('photo_editor.free')} on={cropAspect === 'free'} onPress={() => setAspect('free')} />
                <ToolButton icon="square-outline" label={t('photo_editor.square')} on={cropAspect === 'square'} onPress={() => setAspect('square')} />
                <ToolButton icon="refresh" label={t('photo_editor.rotate')} onPress={rotate} />
              </View>
              <View style={styles.row}>
                <TouchableOpacity onPress={() => { setCrop(null); setMode('draw'); }} style={styles.wideBtn} disabled={busy}>
                  <Text style={styles.wideText}>{t('photo_editor.cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={applyCrop} style={[styles.wideBtn, styles.wideOn]} disabled={busy}>
                  <Text style={styles.wideText}>{t('photo_editor.apply')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

function ToolButton({ icon, label, on, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.toolBtn, on && styles.toolOn]}>
      <Icon name={icon} size={18} color="#fff" />
      <Text style={styles.toolText} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

const CORNER = 18;
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  ui: { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
  topBar: { height: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 },
  topMid: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  topBtn: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.35 },
  pill: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#333', borderRadius: 14, paddingHorizontal: 10, height: 28, marginLeft: 6 },
  pillText: { color: '#fff', fontSize: 12, marginLeft: 4 },
  doneBtn: { backgroundColor: '#1E88E5', borderRadius: 16, paddingHorizontal: 16, height: 32, justifyContent: 'center', marginRight: 4 },
  doneText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  stage: { flex: 1, overflow: 'hidden' },
  center: { flex: 1 },
  busy: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  tools: { paddingHorizontal: 10, paddingTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginBottom: 8, flexWrap: 'wrap' },
  swatchWrap: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', marginHorizontal: 3, borderWidth: 2, borderColor: 'transparent' },
  swatchOn: { borderColor: '#fff' },
  swatch: { width: 22, height: 22, borderRadius: 11, borderWidth: 1, borderColor: '#666' },
  sep: { width: 1, height: 22, backgroundColor: '#444', marginHorizontal: 8 },
  sizeBtn: { width: 34, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center', marginHorizontal: 2 },
  sizeDot: { borderRadius: 7, backgroundColor: '#fff' },
  toolBtn: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: '#222', marginHorizontal: 4 },
  toolOn: { backgroundColor: '#1E88E5' },
  toolText: { color: '#fff', fontSize: 13, marginLeft: 6 },
  hint: { color: '#888', fontSize: 11, textAlign: 'center', marginBottom: 2 },
  wideBtn: { flex: 1, height: 38, borderRadius: 19, backgroundColor: '#222', alignItems: 'center', justifyContent: 'center', marginHorizontal: 6 },
  wideOn: { backgroundColor: '#1E88E5' },
  wideText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  dim: { position: 'absolute', backgroundColor: 'rgba(0,0,0,0.55)' },
  cropBox: { position: 'absolute', borderWidth: 1, borderColor: '#fff' },
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: '#fff' },
  cTL: { left: -3, top: -3, borderLeftWidth: 4, borderTopWidth: 4 },
  cTR: { right: -3, top: -3, borderRightWidth: 4, borderTopWidth: 4 },
  cBL: { left: -3, bottom: -3, borderLeftWidth: 4, borderBottomWidth: 4 },
  cBR: { right: -3, bottom: -3, borderRightWidth: 4, borderBottomWidth: 4 },
});
