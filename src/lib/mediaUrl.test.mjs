import test from 'node:test';
import assert from 'node:assert/strict';
import { isVideoSource, sourceViewerPath, classifyMediaUrl, extractUrl, isInstagramLoginUrl, isVideoHostUrl, YOUTUBE_ID_RE } from './mediaUrl.js';

const ID = 'dQw4w9WgXcQ';

test('every YouTube link form resolves to the same video id', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}&t=42s`,
    `https://www.youtube.com/watch?feature=share&v=${ID}`,
    `https://www.youtube.com/watch?app=desktop&v=${ID}`,
    `https://m.youtube.com/watch?si=x&v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&list=RD`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `youtu.be/${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}?si=abc`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}?rel=0`,
    `https://www.youtube.com/v/${ID}`,
    `HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`,
    `  https://youtube.com./watch?v=${ID}  `,
  ]) {
    const media = classifyMediaUrl(url);
    assert.equal(media?.provider, 'youtube', url);
    assert.equal(media.id, ID, url);
    assert.equal(media.canonicalUrl, `https://www.youtube.com/watch?v=${ID}`);
  }
});

test('look-alike hosts and links that only mention YouTube are not videos', () => {
  for (const url of [
    `https://notyoutube.com/watch?v=${ID}`,
    `https://youtube.com.evil.example/watch?v=${ID}`,
    `https://example.com/?u=youtu.be/${ID}`,
    `https://example.com/youtube.com/watch?v=${ID}`,
    `https://www.notinstagram.com/reel/C1a2B3c4D5e/`,
    'not a url at all',
    '',
    null,
    `ftp://youtube.com/watch?v=${ID}`,
  ]) assert.equal(classifyMediaUrl(url), null, String(url));
});

test('YouTube pages that are not a single video stay unclassified', () => {
  for (const url of [
    'https://www.youtube.com/',
    'https://www.youtube.com/@somechannel',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/channel/UC1234567890123456789012/videos',
    'https://www.youtube.com/watch?v=short',
  ]) assert.equal(classifyMediaUrl(url), null, url);
  assert.equal(isVideoHostUrl('https://www.youtube.com/@somechannel'), true);
});

test('Instagram posts and reels resolve to a canonical post and its embed', () => {
  const cases = [
    ['https://www.instagram.com/reel/C1a2B3c4D5e/', 'reel', 'C1a2B3c4D5e'],
    ['https://instagram.com/reels/C1a2B3c4D5e?igsh=abc', 'reel', 'C1a2B3c4D5e'],
    ['https://www.instagram.com/p/CxYz_-12345/?img_index=1', 'p', 'CxYz_-12345'],
    ['https://www.instagram.com/tv/B8abc/', 'p', 'B8abc'],
    ['https://m.instagram.com/someuser/reel/C1a2B3c4D5e/', 'reel', 'C1a2B3c4D5e'],
    ['instagram.com/reel/C1a2B3c4D5e', 'reel', 'C1a2B3c4D5e'],
  ];
  for (const [url, container, id] of cases) {
    const media = classifyMediaUrl(url);
    assert.equal(media?.provider, 'instagram', url);
    assert.equal(media.id, id);
    assert.equal(media.canonicalUrl, `https://www.instagram.com/${container}/${id}/`);
    assert.equal(media.embedUrl, `https://www.instagram.com/${container}/${id}/embed/`);
  }
});

test('Instagram profile and story pages are not posts', () => {
  for (const url of [
    'https://www.instagram.com/someuser/',
    'https://www.instagram.com/explore/',
    'https://www.instagram.com/p/',
  ]) assert.equal(classifyMediaUrl(url), null, url);
});

const loginUrl = 'https://www.instagram.com/accounts/login/';
const loginWithNext = next => loginUrl + '?next=' + encodeURIComponent(next);

test('Instagram login wrappers yield only the canonical post and embed', () => {
  for (const [next, post] of [
    ['/reel/Cx_123-/?igsh=abc', 'reel/Cx_123-'],
    ['/study.english/p/Q123', 'p/Q123'],
    ['https://instagram.com/reels/ABc/', 'reel/ABc'],
    ['https://www.instagram.com/tv/A123/#frag', 'p/A123'],
    ['https://m.instagram.com/some_user/reel/ABC/?igsh=1', 'reel/ABC'],
  ]) {
    const link = loginWithNext(next);
    assert.equal(isInstagramLoginUrl(link), true);
    assert.deepEqual(classifyMediaUrl(link), classifyMediaUrl('https://www.instagram.com/' + post + '/'));
  }
  const pasted = extractUrl('릴스 instagram.com/accounts/login?next=%2Freel%2Fabc%2F');
  assert.equal(isInstagramLoginUrl(pasted), true);
  assert.equal(classifyMediaUrl(pasted)?.id, 'abc');
  assert.equal(sourceViewerPath({ type: 'screenshot', id: 1, file_path: pasted }), '/video/1');
});

test('unresolved Instagram login links stay identifiable without following untrusted targets', () => {
  for (const link of [
    loginUrl, loginWithNext('/p/ABC') + '&next=/p/DEF',
    ...['', '/someuser/', '/p/', '/p/ABC/extra', '/other/extra/reel/ABC/', '/share/reel/ABC/',
      '/accounts/login/?next=/p/ABC', loginWithNext('/p/ABC'), '%2Freel%2FABC%2F',
      '//www.instagram.com/p/ABC/', '/../../reel/ABC/', '/foo/../reel/ABC/', '/reel/ABC%2Fbad/',
      'https://example.com/reel/ABC/', 'https://www.instagram.com.example.com/p/ABC/',
      'https://www.instagram.com@example.com/p/ABC/', 'https://u:p@instagram.com/p/ABC/',
      'https://instagram.com:8080/p/ABC/', 'http://instagram.com/p/ABC/', 'javascript:/p/ABC',
    ].map(loginWithNext),
  ]) {
    assert.equal(isInstagramLoginUrl(link), true, link);
    assert.equal(classifyMediaUrl(link), null, link);
  }
  for (const link of ['https://instagram.com/reel/ABC/', 'https://notinstagram.com/accounts/login/',
    'https://instagram.com.example.com/accounts/login/', 'https://example.com/?next=/accounts/login/', null]) {
    assert.equal(isInstagramLoginUrl(link), false, String(link));
  }
});

test('shared id rule accepts exactly 11 base64url characters', () => {
  assert.ok(YOUTUBE_ID_RE.test(ID));
  assert.ok(!YOUTUBE_ID_RE.test(`${ID}x`));
  assert.ok(!YOUTUBE_ID_RE.test('dQw4w9WgXc!'));
});

test('the link is taken out of pasted share text', () => {
  assert.equal(extractUrl('재밌는 영상 https://youtu.be/dQw4w9WgXcQ'), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(classifyMediaUrl(extractUrl('Check this out https://youtu.be/dQw4w9WgXcQ'))?.id, 'dQw4w9WgXcQ');
  assert.equal(extractUrl('이거 봐 example.com/a.pdf'), 'example.com/a.pdf');
  assert.equal(extractUrl('  youtu.be/dQw4w9WgXcQ  '), 'youtu.be/dQw4w9WgXcQ');
  assert.equal(extractUrl('링크 없음 그냥 글'), '');
});

test('saved reels and legacy Instagram screenshots open the shared video viewer', () => {
  for (const type of ['url', 'screenshot']) {
    assert.equal(isVideoSource({ type, file_path: 'https://www.instagram.com/reel/Example/' }), true);
    assert.equal(isVideoSource({ type, file_path: 'https://example.com/page' }), false);
    assert.equal(sourceViewerPath({ id: 4, type, file_path: 'https://www.instagram.com/reel/Example/' }), '/video/4');
    assert.equal(sourceViewerPath({ id: 4, type, file_path: 'https://www.example.com/reel/Example/' }), '/viewer/4');
    assert.equal(sourceViewerPath({ id: 4, type, file_path: 'https://www.instagram.com/nasa/' }), '/viewer/4');
  }
  assert.equal(isVideoSource({ type: 'youtube' }), true);
  assert.equal(isVideoSource(null), false);
  assert.equal(sourceViewerPath({ id: 4, type: 'youtube' }), '/youtube/4');
});
