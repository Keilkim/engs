import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, decodeTimedText, getInnertubePlayer } from '../../api/_lib/innertube.js';

process.env.SUPABASE_URL = 'https://supabase.innertube.test';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
const { default: captionsHandler } = await import('../../api/youtube-captions.js');

// The decoder the three routes used to copy, kept as the reference for what
// normal captions must still produce.
const legacyDecode = (s) => (s || '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)));

test('decodeEntities decodes each entity exactly once', () => {
  assert.equal(decodeEntities('a &amp;lt; b'), 'a &lt; b');
  assert.equal(decodeEntities('Q&amp;A &lt;3 &quot;hi&quot; it&apos;s it&#39;s &#x27;x&#x27;'), 'Q&A <3 "hi" it\'s it\'s \'x\'');
  assert.equal(decodeEntities('&#128512;'), '😀');
  assert.equal(decodeEntities('no entities & stray &bogus;'), 'no entities & stray &bogus;');
  assert.equal(decodeEntities(null), '');
});

test('timed-text decoding keeps normal caption output unchanged', () => {
  for (const s of [
    'I don&amp;#39;t know', 'I don&#39;t know', 'Tom &amp; Jerry', 'say &quot;cheese&quot;',
    '&amp;quot;quoted&amp;quot;', '1 &lt; 2 &gt; 0', '&#8212; dash', 'plain text',
  ]) {
    assert.equal(decodeTimedText(s), legacyDecode(s), s);
  }
});

test('getInnertubePlayer posts the ANDROID_VR context with a timeout', async (t) => {
  let call;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    call = { url, init };
    return new Response(JSON.stringify({ videoDetails: { lengthSeconds: '42' } }));
  });
  const player = await getInnertubePlayer('jNQXAC9IVRw');
  assert.equal(player.videoDetails.lengthSeconds, '42');
  assert.equal(call.url, 'https://youtubei.googleapis.com/youtubei/v1/player');
  const body = JSON.parse(call.init.body);
  assert.equal(body.videoId, 'jNQXAC9IVRw');
  assert.equal(body.context.client.clientName, 'ANDROID_VR');
  assert.match(call.init.headers['User-Agent'], /oculus/);
  assert.ok(call.init.signal instanceof AbortSignal);
});

test('getInnertubePlayer rejects a non-2xx player response', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }));
  await assert.rejects(getInnertubePlayer('jNQXAC9IVRw'), /403/);
});

async function lookupCaptions(t, player, trackContent = '') {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/auth/v1/user')) return new Response(JSON.stringify({ id: 'u1' }));
    if (url.includes('youtubei')) return Response.json(player);
    return new Response(trackContent);
  });
  const res = {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await captionsHandler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { videoId: 'jNQXAC9IVRw', lang: 'en' } }, res);
  return res;
}

const playable = { playabilityStatus: { status: 'OK' }, videoDetails: { lengthSeconds: '10' } };
const captioned = {
  ...playable,
  captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', baseUrl: 'https://cap.test/t?x=1' }] } },
};

test('captions route decodes double-escaped srv3 text once per layer', async (t) => {
  const res = await lookupCaptions(t, captioned, '<timedtext><body><p t="0" d="1500">I don&amp;#39;t &amp;amp; <s>won&#39;t</s></p></body></timedtext>');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.hasCaptions, true);
  assert.equal(res.body.segments[0].text, "I don't & won't");
});

test('a playable video without tracks keeps its duration and reports no captions', async (t) => {
  const res = await lookupCaptions(t, playable);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.hasCaptions, false);
  assert.equal(res.body.durationSec, 10);
});

for (const [name, player] of [
  ['login required', { playabilityStatus: { status: 'LOGIN_REQUIRED' } }],
  ['incomplete player response', {}],
  ['track missing its URL', { ...playable, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en' }] } } }],
  ['empty track response', captioned],
]) {
  test(`captions report a lookup failure for ${name}`, async (t) => {
    const res = await lookupCaptions(t, player);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.hasCaptions, undefined);
  });
}
