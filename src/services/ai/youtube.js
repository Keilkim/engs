// YouTube Service - URL parsing, metadata, captions, Whisper transcription

import { apiFetch } from '../apiFetch';
import { classifyMediaUrl } from '../../lib/mediaUrl.js';
import { readPublicVideoCaptions } from './publicVideoCaptions.js';
import { fetchGemini } from './config';
export { mapWhisperError } from './whisperErrors.js';

/**
 * YouTube video id from any YouTube link form (see src/lib/mediaUrl.js), or null.
 */
export function parseYouTubeUrl(url) {
  const media = classifyMediaUrl(url);
  return media?.provider === 'youtube' ? { video_id: media.id } : null;
}

// noembed relays YouTube's oEmbed status in `error`. 400/404 mean the id names
// no public video; other statuses (401 private/embedding off) and transport
// failures say nothing about existence.
const NOT_FOUND_STATUS_RE = /\b40[04]\b/;

/**
 * Get YouTube video metadata using noembed.com (CORS-friendly).
 * Throws `{ code: 'video_not_found' }` only when YouTube says the video does not
 * exist. A flaky lookup resolves with fallback metadata (`verified: false`) so a
 * valid video is never blocked by the metadata service.
 */
export async function getYouTubeMetadata(videoId) {
  const thumbnails = {
    thumbnail_url: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
    thumbnail_url_hq: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
  };
  const fallback = { title: '유튜브 영상', author: '', author_url: null, ...thumbnails, verified: false };
  let data;
  try {
    const url = `https://noembed.com/embed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`noembed ${response.status}`);
    data = await response.json();
  } catch (error) {
    console.warn('[YouTube] Metadata lookup unavailable:', error);
    return fallback;
  }
  if (data?.error) {
    if (NOT_FOUND_STATUS_RE.test(String(data.error))) {
      throw Object.assign(new Error('YouTube video not found'), { code: 'video_not_found' });
    }
    return fallback;
  }
  return {
    title: data.title || '제목 없는 영상',
    author: data.author_name || '',
    author_url: data.author_url || null, // channel URL — backfill material for channel_id
    ...thumbnails,
    verified: true,
  };
}

/**
 * Fetch YouTube captions via our server function (server-to-server, no dead
 * CORS proxies).
 *
 * Contract:
 *  - returns a caption object when captions exist,
 *  - returns an empty segments array when a playable video lists no tracks,
 *  - THROWS when the fetch itself fails, so the caller can report a real
 *    failure and NOT mistake it for "no captions" (which would wrongly steer
 *    the user toward paid Whisper).
 */
export async function fetchYouTubeCaptions(videoId, lang = 'en') {
  const res = await apiFetch('/api/youtube-captions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId, lang }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || '자막을 불러오지 못했어요');
  }

  const data = await res.json();
  // Always return an object (segments may be []) so the caller can read the
  // video duration even when there are no captions.
  return {
    segments: data.segments || [],
    language: data.language || lang,
    source: data.source || 'youtube',
    durationSec: data.durationSec || 0,
    channelId: data.channelId || null,
  };
}

/**
 * Full Whisper transcription flow via server-side API route
 * Audio extraction + transcription happens entirely on the server
 */
export async function transcribeYouTubeWithWhisper(videoId, language = 'en', onProgress, durationSec = 0, signal, { sessionScope, allowPublicVideo = false } = {}) {
  signal?.throwIfAborted();
  onProgress?.(durationSec > 1200 ? '긴 영상을 나눠 음성 인식 중... (시간이 좀 걸려요)' : '오디오 추출 + 음성 인식 중...');

  const response = await apiFetch('/api/whisper', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // durationSec lets the server chunk long videos under Whisper's 25MB limit.
    body: JSON.stringify({ videoId, language, durationSec, ...(allowPublicVideo && { allowPublicVideo: true }) }),
    signal,
    sessionScope,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.error || 'Whisper transcription failed'), {
      code: error.code,
      status: response.status,
      durationSec: error.durationSec,
    });
  }

  return await response.json();
}

// Import needs timed lines. The viewer's separate word-timing upgrade still
// requires Whisper's aligned words and calls the original function directly.
export async function transcribeYouTubeCaptions(videoId, language, onProgress, durationSec, signal, sessionScope) {
  onProgress?.({ step: 'railway' });
  try {
    return await transcribeYouTubeWithWhisper(videoId, language, undefined, durationSec, signal, { sessionScope, allowPublicVideo: true });
  } catch (err) {
    signal?.throwIfAborted();
    if (err.code !== 'YOUTUBE_BOT_BLOCKED') throw err;
    return transcribePublicYouTubeCaptions(videoId, language, onProgress, err.durationSec || durationSec, signal, sessionScope);
  }
}

export function transcribePublicYouTubeCaptions(videoId, language, onProgress, duration, signal, sessionScope) {
  return readPublicVideoCaptions({
    videoId, language, duration, signal, onProgress,
    generate: body => fetchGemini(body, { signal, sessionScope }),
  });
}

/**
 * Parse manual captions (SRT or plain text)
 */
export function parseManualCaptions(text) {
  const lines = text.trim().split('\n');
  const segments = [];
  let currentSegment = null;
  const srtPattern = /(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^\d+$/.test(line)) continue;

    const srtMatch = line.match(srtPattern);
    if (srtMatch) {
      const startTime = parseInt(srtMatch[1]) * 3600 + parseInt(srtMatch[2]) * 60 + parseInt(srtMatch[3]) + parseInt(srtMatch[4]) / 1000;
      const endTime = parseInt(srtMatch[5]) * 3600 + parseInt(srtMatch[6]) * 60 + parseInt(srtMatch[7]) + parseInt(srtMatch[8]) / 1000;
      currentSegment = { start: startTime, end: endTime, text: '' };
    } else if (currentSegment) {
      currentSegment.text += (currentSegment.text ? ' ' : '') + line;
      const nextLine = lines[i + 1]?.trim();
      if (!nextLine || /^\d+$/.test(nextLine) || srtPattern.test(nextLine || '')) {
        if (currentSegment.text) segments.push({ ...currentSegment, id: segments.length });
        currentSegment = null;
      }
    } else {
      if (line.length > 0) {
        const start = segments.length * 3;
        segments.push({ id: segments.length, start, end: start + 3, text: line });
      }
    }
  }

  return { segments, language: 'en', source: 'manual' };
}

/**
 * Format seconds to MM:SS or HH:MM:SS
 */
export function formatTime(seconds) {
  if (!seconds || isNaN(seconds)) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Calculate Whisper cost estimate
 */
export function calculateWhisperCost(durationSeconds) {
  const durationMinutes = durationSeconds / 60;
  const usd = durationMinutes * 0.006;
  const krw = Math.round(usd * 1350);
  return { usd, krw };
}

/**
 * Shared confirm-sheet copy (useConfirm options) for the paid Whisper transcription. Used by
 * both the AddSourceModal (no-captions path) and the viewer's "정밀 타이밍 업그레이드" flow so
 * the cost/consent wording never drifts between the two. Spending cannot be taken back, which
 * is why this asks first.
 */
export function buildWhisperConfirm(durationSec, { allowPublicVideo = false } = {}) {
  const cost = durationSec > 0 ? calculateWhisperCost(durationSec) : calculateWhisperCost(60);
  const costLine = durationSec > 0
    ? `비용: 이 영상(약 ${Math.round(durationSec / 60)}분) 약 $${cost.usd.toFixed(2)} (약 ${cost.krw.toLocaleString()}원)`
    : `비용: 영상 1분당 약 $${cost.usd.toFixed(3)} (약 ${cost.krw}원)`;
  return {
    title: '음성 인식으로 자막을 만들까요?',
    message: allowPublicVideo
      ? `먼저 Whisper로 자막을 만들어요. 유튜브가 서버의 음성 요청을 차단하면 Google Gemini에 공개 영상 링크를 보내 문장별 자막을 만들어요.\nWhisper ${costLine}\nGemini 사용료는 영상과 자막 분량에 따라 달라져요. 구간의 응답이 끊기거나 시간표시를 읽을 수 없으면 그 구간을 나눠 다시 처리해 추가 비용이 들 수 있어요.`
      : `음성 인식(Whisper)은 서버에서 유료 API를 사용해요.\n${costLine}\n소요 시간: 영상 길이에 따라 수 분이 걸릴 수 있어요.`,
    confirmLabel: '음성 인식 시작',
  };
}

/**
 * Check if Whisper is available (server-side key, always true if API route exists)
 */
export function isWhisperAvailable() {
  return true;
}
