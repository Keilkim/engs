import { useEffect, useRef, useState } from 'react';
import { removeUploadedFile, updateSource } from '../../../services/source';
import { prepareWebCapture, storeThumbnail } from '../../../components/modals/sourceHelpers';
import { userFacingMessage } from '../../../i18n/userMessage';

export default function WebCaptureRecovery({ source, onRecovered }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const controllerRef = useRef(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);

  async function recover() {
    if (inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError('');
    try {
      const { thumbnail: preview, ...capture } = await prepareWebCapture(source.file_path, undefined, controller.signal);
      controller.signal.throwIfAborted();
      // The card preview goes to Storage like a new import, so the row never
      // carries an inline image (updateSource removes the previous file).
      const { thumbnail, path } = await storeThumbnail(preview, { signal: controller.signal });
      // Keep the existing id, title, article content, notes and review history.
      // Only replace the display/OCR fields after preparation has succeeded.
      try {
        await updateSource(String(source.id), { ...capture, thumbnail }, controller.signal);
      } catch (err) {
        if (path) removeUploadedFile(path).catch(() => {});
        throw err;
      }
      controller.signal.throwIfAborted();
      // The row is what we just wrote; reading it back would re-download the pages.
      if (mounted.current && controllerRef.current === controller) onRecovered({ ...source, ...capture, thumbnail });
    } catch (err) {
      if (mounted.current && controllerRef.current === controller && err?.name !== 'AbortError') {
        setError(userFacingMessage(err, { fallback: '학습 화면을 복구하지 못했어요. 다시 시도해 주세요.' }));
      }
    } finally {
      inFlight.current = false;
      if (mounted.current && controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section className="web-capture-recovery" aria-label="학습 화면 복구" aria-busy={busy}>
      <p>이 자료는 본문만 저장되어 있어요. 원본 화면을 다시 가져오면 단어를 누르거나 문장을 길게 눌러 학습할 수 있어요.</p>
      <button type="button" className="submit-button" onClick={recover} disabled={busy}>
        {busy ? '학습 화면 준비 중…' : '학습 화면 복구'}
      </button>
      {busy && <button type="button" onClick={() => controllerRef.current?.abort()}>복구 취소</button>}
      {busy && <p role="status">웹페이지를 캡처하고 글자를 인식하고 있어요. 잠시만 기다려 주세요.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
