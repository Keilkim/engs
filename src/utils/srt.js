// Read the cue times supplied by the file so seeking and annotations stay in sync.
export function parseSrt(text) {
  const timing = /^(\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3})\s*-->\s*(\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3})$/;
  const seconds = stamp => {
    const [hours, minutes, seconds] = stamp.replace(',', '.').split(':').map(Number);
    return hours * 3600 + minutes * 60 + seconds;
  };
  const blocks = text.trim().replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
  const cues = blocks.map(block => {
    const lines = block.trim().split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const match = timing.exec(lines.shift()?.trim() || '');
    const cue = lines.join(' ').replace(/<\/?(?:i|b|u)>/gi, '').trim();
    if (!match || !cue) throw new Error('시간과 대사가 들어 있는 SRT 자막 파일을 선택해 주세요.');
    const start = seconds(match[1]);
    const end = seconds(match[2]);
    if (end <= start) throw new Error('자막의 시작 시간과 끝 시간을 확인해 주세요.');
    return { start, end, text: cue };
  });
  const segments = cues.sort((a, b) => a.start - b.start).map((cue, id) => ({ id, ...cue }));
  return { segments, language: 'en', source: 'manual' };
}
