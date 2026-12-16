// A public Instagram embed supplies its own expiring MP4. Resolve it on demand
// and only accept the CDN media belonging to the requested post.
import { classifyMediaUrl } from '../../src/lib/mediaUrl.js';

const UNAVAILABLE = '이 게시물에서 공개 영상을 가져올 수 없어요. 인스타그램에서 재생할 수 있는 공개 영상인지 확인해 주세요.';
const unavailable = () => Object.assign(new Error(UNAVAILABLE), { status: 422 });
// 401 is reserved for this app's session. Signing back in here cannot unlock an embed.
const loginRequired = () => Object.assign(new Error(
  '인스타그램에서 로그인을 요청했어요. 로그인 없이 볼 수 있는 공개 릴스나 게시물 링크를 사용해 주세요.'
), { status: 422 });
const MAX_VIDEO_BYTES = 25_000_000;

function isInstagramLoginResponse(res, url) {
  if (res.status === 401) return new URL(url).hostname === 'www.instagram.com';
  const location = res.headers.get('location');
  if (!location || ![301, 302, 303, 307, 308].includes(res.status)) return false;
  try {
    // Inspect the destination only. Never follow a redirect or send login credentials.
    const target = new URL(location, url);
    return target.protocol === 'https:' && /(?:^|\.)instagram\.com$/.test(target.hostname) &&
      /^\/accounts\/login(?:\/|$)/i.test(target.pathname);
  } catch { return false; }
}

function readContext(script) {
  const match = /"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(script);
  if (!match) return null;
  try { return JSON.parse(JSON.parse(match[1])); } catch { return null; }
}

export function publishedVideo(html, id) {
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (!script.includes('contextJSON')) continue;
    let data = readContext(script);
    if (!data) {
      // Some embeds serialize the player initialization inside a JSON string.
      for (const [token] of script.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
        if (!token.includes('\\"contextJSON\\"')) continue;
        try { data = readContext(JSON.parse(token)); } catch { continue; }
        if (data) break;
      }
    }
    if (data?.context?.shortcode !== id) continue;
    const media = data.gql_data?.shortcode_media;
    if (data.context.copyright_blocked !== false || media?.shortcode !== id ||
        media.is_video !== true || media.owner?.is_private || !Number.isFinite(media.video_duration) ||
        media.video_duration <= 0) throw unavailable();
    const url = cdnUrl(media.video_url);
    if (!url) throw unavailable();
    const thumbnail = cdnUrl(media.thumbnail_src || media.display_url);
    const author = media.owner?.username;
    const title = media.edge_media_to_caption?.edges?.[0]?.node?.text?.split('\n')[0]?.trim().slice(0, 120);
    return { url, duration: media.video_duration, ...(thumbnail && { thumbnail }),
      ...(typeof author === 'string' && { author }), ...(title && { title }) };
  }
  // Even a public embed can contain login links. Only a login title or a
  // login-only document is evidence of a gate when no matching post was found.
  for (const [, text] of html.matchAll(/<(?:title|body|html)\b[^>]*>([^<]+)<\//gi)) {
    if (/^(?:log ?in|로그인)(?:\s*(?:•|&bull;|&#8226;|[-|]|to)\s*instagram)?$/i.test(text.trim())) {
      throw loginRequired();
    }
  }
  throw unavailable();
}

function cdnUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
      /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(u.hostname) ? u.href : null;
  } catch { return null; }
}

async function boundedBody(url, signal, limit, mime, tooLarge) {
  const res = await fetch(url, { redirect: 'manual', signal });
  if (!res.ok || !mime.test(res.headers.get('content-type') || '')) {
    await res.body?.cancel();
    if (res.status === 429 || res.status >= 500) {
      throw Object.assign(new Error('지금은 인스타그램에서 영상을 가져올 수 없어요. 잠시 후 다시 시도해 주세요.'), { status: 503 });
    }
    if (isInstagramLoginResponse(res, url)) throw loginRequired();
    throw unavailable();
  }
  if (Number(res.headers.get('content-length')) > limit) {
    await res.body.cancel();
    throw tooLarge();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function getInstagramPlayback(link, signal) {
  const media = typeof link === 'string' && link.length <= 2048 && classifyMediaUrl(link);
  if (media?.provider !== 'instagram' || media.id.length > 64) {
    throw Object.assign(new Error('인스타그램 릴스 또는 게시물 링크를 확인해 주세요.'), { status: 400 });
  }
  const html = await boundedBody(media.embedUrl, signal, 2_000_000, /^text\/html\b/i, unavailable);
  return publishedVideo(html.toString('utf8'), media.id);
}

export async function getInstagramVideo(link, maxSeconds, signal) {
  const { url, duration } = await getInstagramPlayback(link, signal);
  if (duration > maxSeconds) throw Object.assign(new Error('영상이 너무 길어요.'), { status: 413 });
  const buffer = await boundedBody(url, signal, MAX_VIDEO_BYTES, /^video\/mp4\b/i, () =>
    Object.assign(new Error('이 인스타그램 영상은 자막 생성 파일 한도(25MB)를 넘어요.'), { status: 413 }));
  if (buffer.toString('ascii', 4, 8) !== 'ftyp') throw unavailable();
  return { buffer, duration };
}
