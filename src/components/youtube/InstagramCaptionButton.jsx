import { useEffect, useRef, useState } from 'react';
import { transcribeInstagram } from '../../services/ai/instagram';
import { captureSessionScope, assertSessionScope } from '../../services/sessionScope';
import { updateSource } from '../../services/source';
import { userFacingMessage } from '../../i18n/userMessage';
import TranscriptionProgress from '../modals/TranscriptionProgress';

export default function InstagramCaptionButton({ sourceId, url, onSaved }) {
  const request = useRef(null);
  const pendingSave = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), []);

  async function generate() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const scope = await captureSessionScope();
      const signal = AbortSignal.any([controller.signal, scope.signal]);
      signal.throwIfAborted();
      if (!pendingSave.current || pendingSave.current.scope.signal.aborted || pendingSave.current.scope.userId !== scope.userId) {
        const captions = await transcribeInstagram(url, signal, scope);
        signal.throwIfAborted();
        pendingSave.current = { scope, captions };
      }
      const { captions } = pendingSave.current;
      assertSessionScope(scope);
      await updateSource(String(sourceId), { captions_data: captions }, signal);
      signal.throwIfAborted();
      onSaved(captions);
    } catch (err) {
      if (!controller.signal.aborted && err.name !== 'AbortError') {
        setError(userFacingMessage(err, { fallback: '자막을 준비하지 못했어요. 다시 시도해 주세요.' }));
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }

  return <div className="prepare-progress">
    {busy && <TranscriptionProgress progress={{ step: 'instagram' }} />}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="submit-button is-ai" disabled={busy} onClick={generate}>
      {busy ? '자막 만드는 중…' : pendingSave.current ? '자막 저장 다시 시도' : '음성 인식으로 자막 만들기'}
    </button>
  </div>;
}
