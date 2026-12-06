import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '../feedback';
import TranscriptionProgress from '../modals/TranscriptionProgress';
import { transcribePublicYouTubeCaptions } from '../../services/ai/youtube';
import { GEMINI_TIMING_VERSION } from '../../services/ai/publicVideoCaptions';
import { getSource, updateSource } from '../../services/source';
import { assertSessionScope, captureSessionScope } from '../../services/sessionScope';
import { userFacingMessage } from '../../i18n/userMessage';

export default function GeminiCaptionRepair({ source, duration, onSaved }) {
  const confirm = useConfirm();
  const task = useRef(null);
  const pendingSave = useRef(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => () => task.current?.abort(), []);

  async function repair() {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    try {
      const scope = await captureSessionScope();
      const signal = AbortSignal.any([controller.signal, scope.signal]);
      if (!pendingSave.current && !(await confirm({
        title: '자막 싱크를 다시 맞출까요?',
        message: 'Gemini가 영상을 45초씩 다시 듣고 문장별 자막을 만들어요. 영상과 자막 분량에 따라 API 비용이 들어요.',
        confirmLabel: '자막 다시 맞추기',
      }))) return;
      signal.throwIfAborted();
      setBusy(true);
      setError('');
      if (!pendingSave.current) setProgress(null);
      async function run() {
        const current = await getSource(source.id);
        signal.throwIfAborted();
        assertSessionScope(scope);
        const before = current?.captions_data;
        if (!before || before.source !== 'gemini' || before.timingVersion >= GEMINI_TIMING_VERSION) {
          if (current) onSaved(current);
          return;
        }
        if (!pendingSave.current) {
          pendingSave.current = await transcribePublicYouTubeCaptions(current.youtube_data.video_id, before.language || 'en',
            setProgress, duration, signal, scope);
        }
        signal.throwIfAborted();
        assertSessionScope(scope);
        const captions = { ...before, ...pendingSave.current, originalSegments: before.originalSegments || before.segments };
        const row = await updateSource(String(source.id), { captions_data: captions }, signal, '*', before);
        signal.throwIfAborted();
        pendingSave.current = null;
        onSaved(row);
      }
      if (navigator.locks) {
        await navigator.locks.request('caption-repair:' + scope.userId + ':' + source.id, { ifAvailable: true }, lock => {
          if (!lock) throw new Error('다른 창에서 이 자막을 맞추고 있어요.');
          return run();
        });
      } else await run();
    } catch (err) {
      if (!controller.signal.aborted && err.name !== 'AbortError') {
        setError(userFacingMessage(err, { fallback: '자막 싱크를 맞추지 못했어요. 잠시 후 다시 시도해 주세요.' }));
      }
    } finally {
      task.current = null;
      setBusy(false);
    }
  }

  return <section className="caption-repair" aria-label="기존 자막 싱크">
    {busy && <TranscriptionProgress progress={progress} />}
    {error && <p role="alert">{error}</p>}
    {busy ? <button type="button" onClick={() => task.current?.abort()}>작업 취소</button> :
      <button type="button" onClick={repair}>{pendingSave.current ? '맞춘 자막 다시 저장' : '자막 싱크 다시 맞추기'}</button>}
  </section>;
}
