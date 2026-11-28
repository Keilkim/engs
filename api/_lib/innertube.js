// Shared InnerTube "ANDROID_VR" player client — the same trick yt-dlp relies on
// to get past YouTube's datacenter-IP / PO-token gating. One copy, so a client
// version bump (YouTube retires them often) fixes captions, the shelf resolver
// and the Whisper duration probe together.

export const VR_UA =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 ' +
  '(Linux; U; Android 12L; en_US; Quest 3 Build/SQ3A.220605.009.A1) gzip';

const VR_CLIENT = {
  clientName: 'ANDROID_VR',
  clientVersion: '1.60.19',
  deviceMake: 'Oculus',
  deviceModel: 'Quest 3',
  androidSdkVersion: 32,
  hl: 'en',
  gl: 'US',
};

// A hung InnerTube call must not eat the whole serverless function budget.
export const INNERTUBE_TIMEOUT_MS = 8000;

/** Player response for a video; throws on a non-2xx or a timeout. */
export async function getInnertubePlayer(videoId, { timeoutMs = INNERTUBE_TIMEOUT_MS } = {}) {
  const r = await fetch('https://youtubei.googleapis.com/youtubei/v1/player', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': VR_UA },
    body: JSON.stringify({ videoId, context: { client: VR_CLIENT } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`InnerTube player request failed (${r.status})`);
  return r.json();
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// One level of XML entity decoding (the five XML names + numeric refs), in a
// single pass so each entity is decoded exactly once: `&amp;lt;` → `&lt;`.
export function decodeEntities(s) {
  return (s || '').replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (m, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()];
    const cp = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

// srv3 / timedtext caption text is HTML text escaped again as XML (an
// apostrophe arrives as `&amp;#39;`), so it is unwrapped twice — once per layer.
// Text that was only escaped once comes out the same either way.
export const decodeTimedText = (s) => decodeEntities(decodeEntities(s));
