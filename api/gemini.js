// Vercel Serverless Function - Gemini API Proxy (non-streaming)
/* global process */

import { handleCors, requireUser, consumeQuota, QUOTAS } from './_lib/security.js';
import { buildGeminiRequest, upstreamSignal, UPSTREAM_ERROR_HEADER } from './_lib/gemini.js';
import { widgetReviewExactScore, widgetReviewScoreBody, widgetReviewScore } from './_lib/widgetReviewScore.js';
import { issueWidgetReviewSession, requireWidgetScoreUser, widgetReviewSecret } from './_lib/widgetReviewSession.js';

// Leave the iPhone time to receive the result before its 20-second send deadline.
const WIDGET_SCORE_TIMEOUT_MS = 12_000;

export default async function handler(req, res) {
  if (handleCors(req, res, 'POST')) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!process.env.GOOGLE_API_KEY) {
    return res.status(500).json({ error: 'Google API key not configured' });
  }

  const isWidgetReview = req.body?.task === 'widget-review-score';
  const signal = isWidgetReview ? upstreamSignal(res, WIDGET_SCORE_TIMEOUT_MS) : undefined;
  try {
    const user = isWidgetReview ? await requireWidgetScoreUser(req, res, widgetReviewSecret(), signal) : await requireUser(req, res);
    if (!user) return;

    if (req.body?.task === 'widget-review-session') {
      const secret = widgetReviewSecret();
      if (!secret) return res.status(503).json({ error: '음성 채점 인증을 사용할 수 없어요.' });
      const session = issueWidgetReviewSession(user, secret);
      if (!session) return res.status(401).json({ error: '로그인을 갱신해 주세요.' });
      if (!(await consumeQuota(res, user, 'gemini', 1, QUOTAS.gemini))) return;
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(200).json(session);
    }
    const body = isWidgetReview ? widgetReviewScoreBody(req.body) : req.body;
    if (isWidgetReview && !body) return res.status(400).json({ error: '질문과 뜻, 음성 인식 결과를 확인해 주세요.' });
    const request = buildGeminiRequest(body, 'generateContent');
    if (!request) return res.status(400).json({ error: 'contents required' });

    if (!(await consumeQuota(res, user, 'gemini', 1, QUOTAS.gemini, signal))) return;

    if (isWidgetReview) {
      const score = widgetReviewExactScore(req.body);
      if (score !== null) return res.status(200).json({ score });
    }
    const response = await fetch(request.url, { ...request.init, signal: signal ?? upstreamSignal(res) });
    const data = await response.json();
    if (!response.ok) res.setHeader(UPSTREAM_ERROR_HEADER, '1');
    if (isWidgetReview) {
      if (!response.ok) return res.status(response.status).json({ error: '음성 답변을 채점할 수 없어요.' });
      const score = widgetReviewScore(data);
      if (score === null) return res.status(502).json({ error: '채점 결과를 확인할 수 없어요.' });
      return res.status(200).json({ score });
    }
    res.status(response.status).json(data);
  } catch (err) {
    if (res.destroyed) return; // the browser left; nothing to report to
    if (signal?.reason?.name === 'TimeoutError') {
      return res.status(504).json({ error: '채점 응답 시간이 지났어요. 다시 말해 주세요.' });
    }
    console.error('[gemini]', err.message);
    res.status(err.name === 'TimeoutError' ? 504 : 502).json({ error: 'Gemini request failed' });
  }
}
