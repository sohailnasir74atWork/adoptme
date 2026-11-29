// FramedAvatar snapshot cache (2026-11-29, ported from Blox 5a901f8): the first avatar with a frame+size
// draws the SVG and saves it as a picture; later ones show that picture (one
// image instead of ~130 shapes). A failed save keeps the SVG.
let mockDataURL = jest.fn((cb) => cb('A'.repeat(200)));
jest.mock('react-native-svg', () => {
  const React = require('react');
  const mk = (n) => React.forwardRef((p, ref) => {
    React.useImperativeHandle(ref, () => (n === 'svg_Svg' ? { toDataURL: (cb) => mockDataURL(cb) } : {}));
    return React.createElement(n, p, p.children);
  });
  const names = ['Svg', 'Circle', 'Path', 'Defs', 'LinearGradient', 'RadialGradient', 'Stop', 'ClipPath', 'Image', 'G', 'Ellipse', 'Rect', 'Polygon', 'Line', 'Text'];
  const m = {};
  names.forEach((n) => { m[n] = mk(`svg_${n}`); });
  return { __esModule: true, default: m.Svg, ...m };
});
jest.mock('../Code/Helper/themeColors', () => ({ getThemeColors: () => ({ bg: '#fff', border: '#eee' }) }));

let React;
let renderer;
let FramedAvatar;
let cache;
beforeEach(() => {
  jest.resetModules();
  global.requestIdleCallback = (fn) => { fn(); return 1; };
  global.cancelIdleCallback = () => {};
  mockDataURL = jest.fn((cb) => cb('A'.repeat(200)));
  React = require('react');
  renderer = require('react-test-renderer');
  require('react-native').Image.prefetch = () => Promise.resolve(true);
  const mod = require('../Code/ChatScreen/GroupChat/FramedAvatar');
  FramedAvatar = mod.default;
  cache = mod._snapshotCache;
});

const frame = (id = 'celestial_pearl') => ({ id, borderColors: ['#7c3aed', '#111827'], glowColor: '#a855f7' });
const mount = (props) => {
  let tree;
  renderer.act(() => { tree = renderer.create(React.createElement(FramedAvatar, { avatarUri: 'https://e.com/a.png', frame: frame(), avatarSize: 28, ...props })); });
  return tree;
};
const svgCount = (t) => t.root.findAll((x) => x.type === 'svg_Svg').length;
const images = (t) => t.root.findAll((x) => x.type === 'Image').map((x) => x.props.source?.uri);

test('first avatar draws the SVG and saves it; the next one shows the saved picture', () => {
  const a = mount();
  expect(svgCount(a)).toBe(1);
  expect(mockDataURL).toHaveBeenCalledTimes(1);
  expect(cache.SNAPSHOTS.size).toBe(1);

  const b = mount();
  expect(svgCount(b)).toBe(0);
  const uris = images(b);
  expect(uris[0]).toMatch(/^data:image\/png;base64,A+$/); // the frame picture
  expect(uris).toContain('https://e.com/a.png'); // the photo, on top
  expect(mockDataURL).toHaveBeenCalledTimes(1); // saved once
});

test('a different size or frame is its own picture', () => {
  mount();
  const big = mount({ avatarSize: 72 });
  expect(svgCount(big)).toBe(1);
  const other = mount({ frame: frame('seraph_halo') });
  expect(svgCount(other)).toBe(1);
});

test('a failed save keeps drawing the SVG and does not retry', () => {
  mockDataURL = jest.fn((cb) => cb(''));
  mount();
  const b = mount();
  expect(svgCount(b)).toBe(1);
  expect(mockDataURL).toHaveBeenCalledTimes(1);
  expect(cache.SNAP_FAILED.size).toBe(1);
});

test('changing the frame on a mounted avatar never shows the old picture', () => {
  mount(); // saves void_dragon@28
  let t;
  renderer.act(() => { t = renderer.create(React.createElement(FramedAvatar, { avatarUri: 'u', frame: frame(), avatarSize: 28 })); });
  expect(svgCount(t)).toBe(0);
  renderer.act(() => { t.update(React.createElement(FramedAvatar, { avatarUri: 'u', frame: frame('seraph_halo'), avatarSize: 28 })); });
  expect(svgCount(t)).toBe(1);
});
