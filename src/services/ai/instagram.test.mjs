import test from 'node:test';
import assert from 'node:assert/strict';
import { publishedVideo } from '../../../api/_lib/instagramVideo.js';

process.env.SUPABASE_URL = 'https://ig.fixture.test';
process.env.SUPABASE_ANON_KEY = 'anon-test';
process.env.OPENAI_API_KEY = 'test-key';
const { default: handler } = await import('../../../api/whisper.js');
const code = 'Example_123';
const link = 'https://www.instagram.com/reel/' + code + '/';
const url = 'https://media.cdninstagram.com/public.mp4';
const video = { shortcode: code, is_video: true, video_url: url, video_duration: 27.56 };
function embed(media = video, context = {}, nested = false) {
  const data = { context: { shortcode: code, copyright_blocked: false, ...context }, gql_data: { shortcode_media: media } };
  const payload = JSON.stringify({ contextJSON: JSON.stringify(data) });
  return '<script>load(' + (nested ? JSON.stringify(payload) : payload) + ')</script>';
}

test('reads only the matching, playable public post in both embed encodings', () => {
  for (const nested of [true, false]) {
    assert.deepEqual(publishedVideo(embed(video, {}, nested), code), { url, duration: 27.56 });
  }
  for (const html of [embed({ ...video, shortcode: 'other' }), embed(video, { copyright_blocked: true }),
    embed({ ...video, owner: { is_private: true } }), embed({ ...video, is_video: false }),
    embed({ ...video, video_url: 'https://cdninstagram.com.example.com/a.mp4' }), '<html>Log in</html>']) {
    assert.throws(() => publishedVideo(html, code), e => e.status === 422);
  }
});

function htmlResponse(html) {
  return new Response(html, { headers: { 'content-type': 'text/html' } });
}

async function run(t, { token = 'valid', cap, embedResponse, mediaResponse, allowed = true, bodyUrl = link } = {}) {
  const events = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    if (target === 'https://ig.fixture.test/auth/v1/user') return Response.json({ id: 'test-user' });
    if (target === link + 'embed/') {
      events.push('embed');
      assert.equal(init.redirect, 'manual');
      return embedResponse || htmlResponse(embed());
    }
    if (target === url) {
      events.push('mp4');
      assert.equal(init.redirect, 'manual');
      return mediaResponse || new Response(Buffer.from('0000ftypisom'), { headers: { 'content-type': 'video/mp4', 'content-length': String(cap || 12) } });
    }
    if (target.endsWith('/rpc/consume_api_quota')) {
      events.push('quota');
      assert.equal(JSON.parse(init.body).p_amount, 28);
      return Response.json(allowed);
    }
    if (target === 'https://api.openai.com/v1/audio/transcriptions') {
      events.push('whisper');
      assert.equal(init.body.get('file').type, 'video/mp4');
      return Response.json({ segments: [{ start: 1, end: 3, text: 'Hi.' }], words: [{ start: 1, end: 3, word: 'Hi' }] });
    }
    assert.fail('unexpected destination');
  });
  const res = { code: 200, setHeader() {}, on() {}, status(n) { this.code = n; return this; }, json(body) { this.body = body; } };
  await handler({ headers: token ? { authorization: 'Bearer ' + token } : {}, method: 'POST',
    body: { provider: 'instagram', url: bodyUrl, durationSec: 1 } }, res);
  return { res, events };
}

test('Instagram subtitles use verified duration, the existing user quota and the real media file', async t => {
  const { res, events } = await run(t);
  assert.equal(res.code, 200);
  assert.equal(res.body.segments[0].words[0].word, 'Hi');
  assert.equal(res.body.duration, 27.56);
  assert.deepEqual(events, ['embed', 'mp4', 'quota', 'whisper']);
});

for (const [name, options, code, stages] of [
  ['missing session', { token: null }, 401, []],
  ['invalid link', { bodyUrl: 'https://example.com/' }, 400, []],
  ['redirected media', { mediaResponse: Response.redirect('https://elsewhere.test') }, 422, ['embed', 'mp4']],
  ['oversized media', { cap: 25_000_001 }, 413, ['embed', 'mp4']],
  ['daily limit', { allowed: false }, 429, ['embed', 'mp4', 'quota']],
]) {
  test(name + ' makes no paid transcription request', async t => {
    const { res, events } = await run(t, options);
    assert.equal(res.code, code);
    assert.deepEqual(events, stages);
  });
}

for (const [name, response] of [
  ['relative login redirect', new Response(null, { status: 302, headers: { location: '/accounts/login/?next=%2Freel%2F' } })],
  ['absolute login redirect', Response.redirect('https://www.instagram.com/accounts/login/', 307)],
  ['unauthenticated embed', new Response(null, { status: 401 })],
  ['login page', htmlResponse('<html><head><title>Login • Instagram</title></head></html>')],
  ['Korean login page', htmlResponse('<title>로그인 &bull; Instagram</title>')],
  ['login-only document', htmlResponse('<html>Log in</html>')],
]) {
  test(name + ' identifies Instagram without consuming quota or transcribing', async t => {
    const { res, events } = await run(t, { embedResponse: response });
    assert.equal(res.code, 422);
    assert.match(res.body.error, /인스타그램에서 로그인을 요청.*공개 릴스/);
    assert.deepEqual(events, ['embed']);
  });
}

for (const [name, options] of [
  ['rate-limited embed', { embedResponse: new Response(null, { status: 429 }) }],
  ['unavailable embed service', { embedResponse: new Response(null, { status: 503 }) }],
  ['unavailable media service', { mediaResponse: new Response(null, { status: 502 }) }],
]) {
  test(name + ' asks for a retry without consuming quota or transcribing', async t => {
    const { res, events } = await run(t, options);
    assert.equal(res.code, 503);
    assert.match(res.body.error, /인스타그램.*잠시 후 다시 시도/);
    assert.deepEqual(events, options.mediaResponse ? ['embed', 'mp4'] : ['embed']);
  });
}

test('a login link alone does not override a playable or a private post', () => {
  const navigation = '<a href="/accounts/login/">Log in</a>';
  assert.deepEqual(publishedVideo(navigation + embed(), code), { url, duration: 27.56 });
  assert.throws(() => publishedVideo(navigation + embed({ ...video, owner: { is_private: true } }), code),
    e => e.status === 422 && !e.message.includes('로그인'));
  assert.throws(() => publishedVideo(navigation, code), e => e.status === 422 && !e.message.includes('로그인'));
});

test('a redirect to a lookalike login page stays unavailable', async t => {
  const { res, events } = await run(t, { embedResponse: Response.redirect('https://instagram.com.example.test/accounts/login/') });
  assert.equal(res.code, 422);
  assert.doesNotMatch(res.body.error, /로그인/);
  assert.deepEqual(events, ['embed']);
});

test('playback resolves public metadata without downloading or transcribing the media', async t => {
  const { default: playback } = await import('../../../api/instagram-video.js');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url === 'https://ig.fixture.test/auth/v1/user') return Response.json({ id: 'test-user' });
    assert.equal(url, link + 'embed/');
    const media = { ...video, owner: { username: 'public_account' },
      thumbnail_src: 'https://external.example.test/img.jpg',
      edge_media_to_caption: { edges: [{ node: { text: 'Public reel\nSecond line' } }] } };
    return new Response(embed(media), { headers: { 'content-type': 'text/html' } });
  });
  const headers = {};
  const response = { setHeader(k, v) { headers[k] = v; }, on() {},
    status(n) { this.code = n; return this; }, json(value) { this.body = value; } };
  await playback({ method: 'POST', headers: {}, body: { url: link } }, response);
  assert.equal(response.code, 401);
  assert.equal(calls.length, 0);

  await playback({ method: 'POST', headers: { authorization: 'Bearer metadata-test-user' }, body: { url: link } }, response);
  assert.equal(response.code, 200);
  assert.deepEqual(response.body, { url, duration: 27.56, author: 'public_account', title: 'Public reel' });
  assert.equal(headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(calls, ['https://ig.fixture.test/auth/v1/user', link + 'embed/']);
});
