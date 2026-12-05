// A scoped native client cannot call Supabase itself. Seal its existing, verified access
// token so the score route can still charge the same auth.uid()-protected quota RPC.
// Never include a refresh token, issue beyond the underlying JWT expiry, or open this
// credential in a general AI, authentication, or database route.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { requireUser, WIDGET_SESSION_PREFIX } from './security.js';

const AUDIENCE = 'orange-dust/widget-review-score/v1';
const AAD = Buffer.from(AUDIENCE);
const MAX_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_JWT_LENGTH = 8192;

export function widgetReviewSecret(env = process.env) {
  const secret = env.WIDGET_REVIEW_SESSION_SECRET || env.GOOGLE_API_KEY;
  if (!secret) return null;
  // Older development setups sometimes configured a Google key under VITE_.
  // A credential designated for a browser bundle must never seal a user session.
  return Object.entries(env).some(([name, value]) => name.startsWith('VITE_') && value === secret) ? null : secret;
}

function encryptionKey(secret) {
  return hkdfSync('sha256', secret, 'orange-dust-server', AAD, 32);
}

function jwtExpiry(token, owner) {
  if (typeof token !== 'string' || token.length > MAX_JWT_LENGTH) return null;
  try {
    const fields = token.split('.');
    if (fields.length !== 3) return null;
    const claims = JSON.parse(Buffer.from(fields[1], 'base64url').toString('utf8'));
    return claims.sub === owner && Number.isSafeInteger(claims.exp) ? claims.exp : null;
  } catch {
    return null;
  }
}

// user.token has already been checked by Supabase's /auth/v1/user.
export function issueWidgetReviewSession(user, secret, now = Date.now()) {
  if (!secret) return null;
  const issued = Math.floor(now / 1000);
  const upstreamExpiry = jwtExpiry(user.token, user.id);
  if (!upstreamExpiry || upstreamExpiry <= issued) return null;
  const exp = Math.min(upstreamExpiry, issued + MAX_TTL_SECONDS);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(secret), iv);
  cipher.setAAD(AAD);
  const payload = JSON.stringify({ aud: AUDIENCE, sub: user.id, exp, access: user.token });
  const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const token = WIDGET_SESSION_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
  return { token, ownerId: user.id, expiresAt: new Date(exp * 1000).toISOString() };
}

export function openWidgetReviewSession(token, secret, now = Date.now()) {
  if (!secret || !token.startsWith(WIDGET_SESSION_PREFIX) || token.length > MAX_JWT_LENGTH * 2) return null;
  const encoded = token.slice(WIDGET_SESSION_PREFIX.length);
  if (!/^[\w-]+$/.test(encoded)) return null;
  try {
    const packed = Buffer.from(encoded, 'base64url');
    if (packed.length <= 28 || packed.toString('base64url') !== encoded) return null;
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(secret), packed.subarray(0, 12));
    decipher.setAAD(AAD);
    decipher.setAuthTag(packed.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]);
    const grant = JSON.parse(plaintext.toString('utf8'));
    const upstreamExpiry = jwtExpiry(grant.access, grant.sub);
    if (grant.aud !== AUDIENCE || typeof grant.sub !== 'string' || !grant.sub || !Number.isSafeInteger(grant.exp)
        || !upstreamExpiry || grant.exp > upstreamExpiry || grant.exp <= Math.floor(now / 1000)) return null;
    return { id: grant.sub, token: grant.access };
  } catch {
    return null;
  }
}

export async function requireWidgetScoreUser(req, res, secret, signal) {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
  if (!token?.startsWith(WIDGET_SESSION_PREFIX)) return requireUser(req, res, signal);
  const grant = openWidgetReviewSession(token, secret);
  if (grant) {
    const user = await requireUser({ headers: { authorization: `Bearer ${grant.token}` } }, res, signal);
    if (!user || user.id === grant.id) return user;
  }
  res.status(401).json({ error: '앱을 열어 음성 채점 로그인을 갱신해 주세요.' });
  return null;
}
