import { handleCors, requireUser } from './_lib/security.js';
import { getInstagramPlayback } from './_lib/instagramVideo.js';
import { upstreamSignal } from './_lib/gemini.js';

export default async function handler(req, res) {
  if (handleCors(req, res, 'POST')) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'private, no-store');
  const signal = upstreamSignal(res, 15000);
  try {
    if (!(await requireUser(req, res, signal))) return;
    const media = await getInstagramPlayback(req.body?.url, signal);
    return res.status(200).json(media);
  } catch (err) {
    if (!res.destroyed) return res.status(err.status || 502).json({
      error: err.status ? err.message : '인스타그램 영상을 불러오지 못했어요.',
    });
  }
}
