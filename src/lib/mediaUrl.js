// One classifier for video links, shared by the browser and the api/ routes.
// It reads the parsed URL (host family, query params, path structure) rather
// than matching text, so every YouTube form (watch?…&v=, youtu.be, /shorts,
// /live, /embed, /v, nocookie, m./music.) is one rule, and look-alike hosts
// (notyoutube.com, ?u=youtu.be/…) never match.

// A YouTube video id. api/_lib/security.js validates ids with the same rule.
export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
// Instagram shortcodes are base64url without a fixed length.
const INSTAGRAM_CODE_RE = /^[A-Za-z0-9_-]+$/;
// Instagram's post containers: the path segment right before a shortcode.
const INSTAGRAM_POST_SEGMENTS = new Set(['p', 'reel', 'reels', 'tv']);
const INSTAGRAM_LOGIN_PATH = /^\/accounts\/login\/?$/i;

function parseUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /\s/.test(text)) return null;
  // Pasted links often lack a scheme ("youtu.be/…").
  const withScheme = /^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/:]+:\d/.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * The link inside pasted text. Share sheets paste "제목 https://youtu.be/…", so text with
 * spaces yields its first token that is an http(s) URL with an explicit scheme, else its
 * first scheme-less token that names a dotted host; a single token is returned as is.
 * @returns {string} the link, or '' when the text holds none
 */
export function extractUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!/\s/.test(text)) return text;
  const tokens = text.split(/\s+/);
  const schemed = tokens.find(token => /^https?:\/\//i.test(token) && parseUrl(token));
  if (schemed) return schemed;
  return tokens.find(token => parseUrl(token)?.hostname.includes('.')) || '';
}

const inFamily = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const segmentsOf = url => url.pathname.split('/').filter(Boolean);

function youtubeId(url, host) {
  const v = url.searchParams.get('v');
  if (v !== null) return YOUTUBE_ID_RE.test(v) ? v : null;
  const segments = segmentsOf(url);
  if (inFamily(host, 'youtu.be')) return YOUTUBE_ID_RE.test(segments[0] || '') ? segments[0] : null;
  // /ID or /<kind>/ID. Deeper paths are channels/playlists, never one video.
  // A plausible-looking channel path is rejected later by the oEmbed check.
  if (!segments.length || segments.length > 2) return null;
  const last = segments[segments.length - 1];
  return YOUTUBE_ID_RE.test(last) ? last : null;
}

function youtube(url, host) {
  const id = youtubeId(url, host);
  return id && {
    provider: 'youtube',
    label: 'YouTube',
    id,
    kind: 'video',
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube.com/embed/${id}`,
  };
}

export function isInstagramLoginUrl(raw) {
  const url = parseUrl(raw);
  return !!url && inFamily(url.hostname.replace(/\.$/, ''), 'instagram.com') && INSTAGRAM_LOGIN_PATH.test(url.pathname);
}

// A pasted login page may contain the original post. URLSearchParams decodes
// once. Read only an explicit post path and never navigate to the next URL.
function instagramLoginPost(url) {
  const next = url.searchParams.getAll('next');
  if (next.length !== 1) return [];
  const path = next[0].split(/[?#]/, 1)[0]
    .replace(/^https:\/\/(?:(?:www|m)\.)?instagram\.com(?=\/)/i, '');
  const match = /^\/(?:([\w.]{1,30})\/)?([a-z]+)\/([\w-]{1,64})\/?$/i.exec(path);
  if (!match) return [];
  const [, user, container, code] = match;
  if (user && (user.toLowerCase() === 'share' || user.startsWith('.') || user.endsWith('.'))) return [];
  return [container, code];
}

function instagram(url) {
  const segments = INSTAGRAM_LOGIN_PATH.test(url.pathname) ? instagramLoginPost(url) : segmentsOf(url);
  // Also covers profile-scoped post URLs (/<user>/reel/<code>/).
  const at = segments.findIndex((s, i) => INSTAGRAM_POST_SEGMENTS.has(s.toLowerCase()) && INSTAGRAM_CODE_RE.test(segments[i + 1] || ''));
  if (at < 0) return null;
  const id = segments[at + 1];
  // Instagram serves reels under /reel/ and every other post under /p/.
  const container = segments[at].toLowerCase().startsWith('reel') ? 'reel' : 'p';
  const canonicalUrl = `https://www.instagram.com/${container}/${id}/`;
  return { provider: 'instagram', label: 'Instagram', id, kind: 'video', canonicalUrl, embedUrl: `${canonicalUrl}embed/` };
}

// Each provider is recognised by its domain family; its reader returns null when
// the link is on that host but not a single video/post.
const PROVIDERS = [
  { domains: ['youtube.com', 'youtube-nocookie.com', 'youtu.be'], read: youtube },
  { domains: ['instagram.com'], read: instagram },
];

function providerFor(url) {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const provider = PROVIDERS.find(p => p.domains.some(d => inFamily(host, d)));
  return provider && { provider, host };
}

/**
 * Classify a pasted/stored link as a video post.
 * @returns {{provider:'youtube'|'instagram', label:string, id:string, kind:'video', canonicalUrl:string, embedUrl:string} | null}
 */
export function classifyMediaUrl(raw) {
  const url = parseUrl(raw);
  const match = url && providerFor(url);
  return (match && match.provider.read(url, match.host)) || null;
}

/** True when the link points at a video host at all (even a non-video page on it). */
export function isVideoHostUrl(raw) {
  const url = parseUrl(raw);
  return Boolean(url && providerFor(url));
}

export function instagramSource(source) {
  if (source?.type !== 'url' && source?.type !== 'screenshot') return null;
  const media = classifyMediaUrl(source.file_path);
  return media?.provider === 'instagram' ? media : null;
}

export function isVideoSource(source) {
  return source?.type === 'youtube' || !!instagramSource(source);
}

export function sourceViewerPath(source) {
  const screen = source.type === 'youtube' ? 'youtube' : instagramSource(source) ? 'video' : 'viewer';
  return `/${screen}/${source.id}`;
}
