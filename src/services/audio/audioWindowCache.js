// Windowed audio fetch + decode cache for the gap-expanded engine.
//
// The Railway audio server (youtube-audio-server) allows cross-origin calls that
// carry the user's Supabase session token (apiFetch), so the browser calls it
// directly (no Vercel proxy: that would add a 4.5MB body
// cap and a second 60s timeout for zero benefit). We fetch the video's audio in
// ~2-minute windows on demand, decode to PCM, downmix to MONO (halves memory),
// and keep at most a couple of decoded windows plus a small compressed LRU so
// backward seeks don't re-hit yt-dlp.

import { apiFetch } from '../apiFetch';

const RAILWAY_URL =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_RAILWAY_AUDIO_URL) ||
  'https://youtube-audio-server-production-711c.up.railway.app';

const DEFAULTS = {
  windowSec: 120,
  marginSec: 3.5,        // fetch a little before/after so any capped span (≤3s) + lead-in is fully contained
  maxDecoded: 2,
  maxCompressedBytes: 12 * 1024 * 1024,
  // Abort a window request the server never answers, so its yt-dlp job (killed
  // server-side when we hang up) frees its slot.
  fetchTimeoutMs: 60000,
  // A failed window is retried after 2s, 4s, 8s… (capped), and given up on
  // after maxAttempts or a refusal that won't change on retry.
  retryBaseMs: 2000,
  retryMaxMs: 30000,
  maxAttempts: 4,
};

// 4xx means the request itself is refused (bad id, auth); retrying the same
// request can't help — except timeouts and rate limits, which pass.
const isPermanentStatus = (status) => status >= 400 && status < 500 && status !== 408 && status !== 429;
const staleError = () => new DOMException('stale', 'AbortError');

// atob → Uint8Array without blowing the call stack on large payloads.
function base64ToBytes(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Average all channels into one Float32Array (mono). Speech loses nothing
// meaningful and memory drops ~2x versus keeping stereo.
function downmixToMono(audioBuffer, ctx) {
  const ch = audioBuffer.numberOfChannels;
  const len = audioBuffer.length;
  if (ch === 1) return audioBuffer;
  const mono = ctx.createBuffer(1, len, audioBuffer.sampleRate);
  const out = mono.getChannelData(0);
  for (let c = 0; c < ch; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += data[i] / ch;
  }
  return mono;
}

export class AudioWindowCache {
  constructor({ videoId, ctx, videoDuration, ...opts }) {
    this.videoId = videoId;
    this.ctx = ctx;
    this.videoDuration = videoDuration || Infinity;
    this.opts = { ...DEFAULTS, ...opts };
    this.decoded = new Map();   // windowIndex -> { buffer(mono AudioBuffer), samples(Float32Array), contentStart, sampleRate }
    this.decodedOrder = [];     // LRU order of decoded window indices
    this.compressed = new Map(); // windowIndex -> ArrayBuffer (raw mp3), LRU
    this.compressedOrder = [];
    this.compressedBytes = 0;
    this.inflight = new Map();   // windowIndex -> { promise, controller }
    this.failures = new Map();   // windowIndex -> { attempts, retryAt, permanent }
  }

  windowIndexFor(contentTime) {
    return Math.max(0, Math.floor(contentTime / this.opts.windowSec));
  }

  // Nominal content start of a window (before margin).
  windowContentStart(index) {
    return index * this.opts.windowSec;
  }

  // Abort in-flight windows that are no longer wanted (after a seek: all but the
  // target and the one after it). A kept request carries on, so seeking within
  // a window that is already loading doesn't start a second download.
  cancelExcept(keep = []) {
    for (const [index, c] of this.inflight) {
      if (keep.includes(index)) continue;
      c.controller.abort();
      this.inflight.delete(index);
    }
  }

  // Whether a failed window may be requested again yet (backoff), or ever.
  canRequest(index, now = Date.now()) {
    const f = this.failures.get(index);
    return !f || (!f.permanent && now >= f.retryAt);
  }

  isPermanentFailure(index) {
    return !!this.failures.get(index)?.permanent;
  }

  _recordFailure(index, err) {
    const attempts = (this.failures.get(index)?.attempts || 0) + 1;
    const backoff = Math.min(this.opts.retryBaseMs * 2 ** (attempts - 1), this.opts.retryMaxMs);
    const refused = isPermanentStatus(err.status);
    this.failures.set(index, {
      attempts,
      retryAt: Date.now() + Math.max(backoff, err.retryAfterMs || 0),
      refused,
      permanent: attempts >= this.opts.maxAttempts || refused,
    });
  }

  // A give-up after repeated busy/timeout errors holds for this run of slow mode only:
  // the server may have recovered by the next time the learner turns it on. Refusals
  // (4xx other than 408/429) won't change on retry and stay for the session.
  resetTransientFailures() {
    for (const [index, failure] of this.failures) {
      if (!failure.refused) this.failures.delete(index);
    }
  }

  async _fetchCompressed(index, signal) {
    if (this.compressed.has(index)) return this.compressed.get(index);
    const nominalStart = this.windowContentStart(index);
    const startSec = Math.max(0, nominalStart - this.opts.marginSec);
    const rawDur = this.opts.windowSec + this.opts.marginSec * 2;
    const durationSec = Math.min(rawDur, Math.max(1, this.videoDuration - startSec));

    const res = await apiFetch(`${RAILWAY_URL}/api/extract-audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: this.videoId, startSec, durationSec }),
      signal,
    });
    if (signal.aborted) throw staleError();
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      const retryAfterSec = Number(res.headers.get('Retry-After'));
      throw Object.assign(new Error(e.error || `Audio window fetch failed (${res.status})`), {
        status: res.status,
        retryAfterMs: retryAfterSec > 0 ? retryAfterSec * 1000 : 0,
      });
    }
    const data = await res.json();
    if (!data.audioBase64) throw new Error('No audio data returned');
    const bytes = base64ToBytes(data.audioBase64);
    this._putCompressed(index, bytes.buffer);
    return bytes.buffer;
  }

  _putCompressed(index, arrayBuffer) {
    if (this.compressed.has(index)) return;
    this.compressed.set(index, arrayBuffer);
    this.compressedOrder.push(index);
    this.compressedBytes += arrayBuffer.byteLength;
    while (this.compressedBytes > this.opts.maxCompressedBytes && this.compressedOrder.length > 1) {
      const evict = this.compressedOrder.shift();
      const buf = this.compressed.get(evict);
      if (buf) this.compressedBytes -= buf.byteLength;
      this.compressed.delete(evict);
    }
  }

  // Returns { buffer, samples, contentStart, sampleRate } for the window; fetches
  // + decodes if needed. Concurrent calls for the same window coalesce.
  async getDecoded(index) {
    if (this.decoded.has(index)) {
      this._touchDecoded(index);
      return this.decoded.get(index);
    }
    if (this.inflight.has(index)) return this.inflight.get(index).promise;

    const controller = new AbortController();
    const { signal } = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.opts.fetchTimeoutMs);
    const promise = (async () => {
      let mp3;
      try {
        mp3 = await this._fetchCompressed(index, signal);
      } catch (err) {
        // Our own deadline is a real failure, not a superseded request.
        if (timedOut) throw new Error('Audio window fetch timed out');
        throw err;
      } finally {
        clearTimeout(timer);
      }
      // decodeAudioData DETACHES its input ArrayBuffer, which would corrupt the
      // cached mp3 for a later re-decode (backward seek). Decode a copy.
      const decodedRaw = await this.ctx.decodeAudioData(mp3.slice(0));
      if (signal.aborted) throw staleError();
      const mono = downmixToMono(decodedRaw, this.ctx);
      const nominalStart = this.windowContentStart(index);
      const contentStart = Math.max(0, nominalStart - this.opts.marginSec); // window-local t=0 maps to this content time
      const entry = {
        buffer: mono,
        samples: mono.getChannelData(0),
        contentStart,
        sampleRate: mono.sampleRate,
      };
      this._putDecoded(index, entry);
      return entry;
    })();

    const entry = { promise, controller };
    this.inflight.set(index, entry);
    try {
      const decoded = await promise;
      this.failures.delete(index);
      return decoded;
    } catch (err) {
      if (err?.name !== 'AbortError') this._recordFailure(index, err);
      throw err;
    } finally {
      // Only clear if OUR entry is still current — a cancelled promise settling
      // after a re-request must not erase the new inflight request.
      if (this.inflight.get(index) === entry) this.inflight.delete(index);
    }
  }

  _putDecoded(index, entry) {
    this.decoded.set(index, entry);
    this._touchDecoded(index);
    while (this.decodedOrder.length > this.opts.maxDecoded) {
      const evict = this.decodedOrder.shift();
      if (evict !== index) this.decoded.delete(evict);
    }
  }

  _touchDecoded(index) {
    const i = this.decodedOrder.indexOf(index);
    if (i >= 0) this.decodedOrder.splice(i, 1);
    this.decodedOrder.push(index);
  }

  // Kick off a background fetch+decode for a window (prefetch). Errors are
  // recorded for backoff rather than thrown; the playback tick calls this every
  // 100ms, so without the backoff a failing window would be re-requested ~10×/s.
  prefetch(index) {
    if (index < 0) return;
    if (this.windowContentStart(index) >= this.videoDuration) return;
    if (this.decoded.has(index) || this.inflight.has(index)) return;
    if (!this.canRequest(index)) return;
    this.getDecoded(index).catch(() => {});
  }

  dispose() {
    this.cancelExcept([]);
    this.failures.clear();
    this.decoded.clear();
    this.decodedOrder = [];
    this.compressed.clear();
    this.compressedOrder = [];
    this.compressedBytes = 0;
  }
}

export default AudioWindowCache;
