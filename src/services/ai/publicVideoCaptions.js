// Keep each response small enough for the app's 8192-token generation limit.
const CLIP_SECONDS = 300;
const MAX_SECONDS = 3 * 60 * 60;
const UNAVAILABLE = '이 공개 영상에서 시간표시가 있는 대사를 확인하지 못했어요.';

class InvalidClipOutput extends Error {}

function parseClip(result, start, length) {
  const candidate = result?.candidates?.[0];
  const usedMedia = result?.usageMetadata?.promptTokensDetails?.some(item =>
    (item.modality === 'VIDEO' || item.modality === 'AUDIO') && item.tokenCount > 0);
  if (!usedMedia) throw new Error('영상 입력을 확인할 수 없어 자막을 만들지 못했어요.');
  if (candidate?.finishReason !== 'STOP') {
    if (candidate?.finishReason === 'MAX_TOKENS') throw new InvalidClipOutput('영상 구간의 자막 응답이 중간에 끊겼어요.');
    throw new Error('영상 서비스에서 이 구간의 자막을 제공할 수 없어요.');
  }

  const text = candidate.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('');
  let cues;
  try { cues = JSON.parse(text); } catch { throw new InvalidClipOutput(UNAVAILABLE); }
  if (!Array.isArray(cues)) throw new InvalidClipOutput(UNAVAILABLE);
  return cues.map(cue => {
    if (!Number.isFinite(cue?.start) || !Number.isFinite(cue.end) || cue.start < 0 ||
        cue.start >= length || cue.end <= cue.start || typeof cue.text !== 'string' || !cue.text.trim()) {
      throw new InvalidClipOutput(UNAVAILABLE);
    }
    return { start: start + cue.start, end: start + Math.min(length, cue.end), text: cue.text.trim() };
  }).sort((a, b) => a.start - b.start);
}

export async function readPublicVideoCaptions({ videoId, duration, language, generate, signal }) {
  if (duration > MAX_SECONDS) throw new Error('영상이 너무 길어요 (최대 180분).');
  if (!/^[\w-]{11}$/.test(videoId) || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('영상 길이를 확인할 수 없어 자막을 만들지 못했어요.');
  }

  async function readClip(start, end) {
    signal?.throwIfAborted();
    const length = end - start;
    const result = await generate({
      contents: [{ role: 'user', parts: [
        {
          fileData: { fileUri: 'https://www.youtube.com/watch?v=' + videoId, mimeType: 'video/mp4' },
          videoMetadata: { startOffset: start + 's', endOffset: end + 's' },
        },
        { text: 'Caption the audible ' + language + ' speech in this clip for language learning. Use the actual audio only. '
          + 'Return start and end as decimal seconds relative to the start of this clip. Each cue must satisfy 0 <= start < end <= ' + length + '. '
          + 'Use the clip end for speech cut off there. Include speech from the whole clip in chronological order. '
          + 'Skip music and silence. Do not translate, describe scenes, or infer dialogue. Return an empty array for a silent clip.' },
      ] }],
      generationConfig: {
        temperature: 0, maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: 'minimal' },
        responseMimeType: 'application/json',
        responseSchema: { type: 'ARRAY', items: { type: 'OBJECT', required: ['start', 'end', 'text'], properties: {
          start: { type: 'NUMBER', minimum: 0, maximum: length }, end: { type: 'NUMBER', minimum: 0, maximum: length },
          text: { type: 'STRING' },
        } } },
      },
    });
    signal?.throwIfAborted();
    return parseClip(result, start, length);
  }

  const segments = [];
  for (let start = 0; start < duration; start += CLIP_SECONDS) {
    const end = Math.min(start + CLIP_SECONDS, duration);
    let clip;
    try {
      clip = await readClip(start, end);
    } catch (error) {
      // Recover only unusable model output. Each half gets one attempt.
      const middle = start + Math.floor((end - start) / 2);
      if (!(error instanceof InvalidClipOutput) || middle <= start) throw error;
      const first = await readClip(start, middle);
      clip = first.concat(await readClip(middle, end));
    }
    for (const cue of clip) segments.push({ id: segments.length, ...cue });
  }
  if (!segments.length) throw new Error('영상에서 알아들을 수 있는 말소리를 찾지 못했어요.');
  return { segments, source: 'gemini', language, duration };
}
