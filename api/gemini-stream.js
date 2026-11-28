// Vercel Serverless Function - Gemini API Streaming Proxy
/* global process */

import { handleCors, requireUser, consumeQuota, QUOTAS } from './_lib/security.js';
import { buildGeminiRequest, upstreamSignal, UPSTREAM_ERROR_HEADER } from './_lib/gemini.js';

export const config = {
  supportsResponseStreaming: true,
};

export default async function handler(req, res) {
  if (handleCors(req, res, 'POST')) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!process.env.GOOGLE_API_KEY) {
    return res.status(500).json({ error: 'Google API key not configured' });
  }

  const user = await requireUser(req, res);
  if (!user) return;

  const request = buildGeminiRequest(req.body, 'streamGenerateContent');
  if (!request) return res.status(400).json({ error: 'contents required' });

  if (!(await consumeQuota(res, user, 'gemini', 1, QUOTAS.gemini))) return;

  const signal = upstreamSignal(res);
  let reader;
  try {
    const response = await fetch(request.url, { ...request.init, signal });

    if (!response.ok) {
      const error = await response.text();
      res.setHeader(UPSTREAM_ERROR_HEADER, '1');
      return res.status(response.status).end(error);
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    reader = response.body.getReader();
    while (!res.destroyed) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch (err) {
    if (res.destroyed) return; // the browser left; nothing to report to
    console.error('[gemini-stream]', err.message);
    if (!res.headersSent) {
      return res.status(err.name === 'TimeoutError' ? 504 : 502).json({ error: 'Gemini request failed' });
    }
    // The 200 is already sent, so say it in-band: otherwise the client sees a
    // clean end and keeps a cut-off reply as if it were complete.
    res.write(`data: ${JSON.stringify({ error: { message: 'stream interrupted' } })}\n\n`);
  } finally {
    // Cancelling (not just releasing) closes the upstream body, which stops
    // generation when the loop exits early because the browser disconnected.
    reader?.cancel().catch(() => {});
    if (!res.writableEnded) res.end();
  }
}
