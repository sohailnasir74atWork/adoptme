// feedFreshness.js — "are the values on this phone the newest ones?" (2026-12-03,
// features LOG "Value push opens what changed").
//
// One HEAD request per value file asks the CDN when the file was last
// uploaded (Last-Modified) — a few hundred bytes, no body. The values
// publisher (DataFetching/publish-all) purges the CDN on every upload, so the
// plain URL always answers with the newest upload time. HEAD is never kept
// in the phone's HTTP cache, so it cannot answer with an old copy.
//
// The new file is then downloaded from `url?v=<upload time>`: every phone
// asks for the same URL per version, so the CDN edge keeps one copy (no
// extra origin traffic), and the phone's own HTTP cache, which keeps the
// bare URL for days (Bunny sends max-age up to 30 days), can never answer
// with an older version.
//
// Never throws: any failure answers null and the caller keeps its old rules.

export const FEED_CHECK_MS = 30 * 60 * 1000; // at most one check per 30 min (push opens skip this)

/** HEAD `url` → { at: upload time in ms, tag: short version string } or null. */
export const feedVersion = async (url, timeoutMs = 6000) => {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'HEAD', ...(controller ? { signal: controller.signal } : {}) });
    if (!res?.ok) return null;
    const at = Date.parse(res.headers?.get?.('last-modified') || '');
    const etag = String(res.headers?.get?.('etag') || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
    if (Number.isFinite(at) && at > 0) return { at, tag: at.toString(36) };
    return etag ? { at: null, tag: etag } : null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/** `url` with the version as its cache key; the plain URL when there is none. */
export const versionedUrl = (url, version) => (version?.tag
  ? `${url}${url.includes('?') ? '&' : '?'}v=${version.tag}`
  : url);

/**
 * Did any file get uploaded after this phone last saved the values?
 * fetchedAt: when the phone last saved them (its own clock). seenAt: the
 * newest upload time it already reacted to (CDN clock) — so a phone whose
 * clock runs behind reloads once per upload, never in a loop.
 */
export const newerOnCdn = (versions, fetchedAt, seenAt) => {
  const since = Math.max(Number(fetchedAt) || 0, Number(seenAt) || 0);
  return (versions || []).some((v) => v?.at && v.at > since);
};

/** Newest upload time among the versions, or 0. */
export const newestAt = (versions) => (versions || []).reduce((m, v) => Math.max(m, v?.at || 0), 0);
