import { useEffect, useRef, useState } from 'react';
import { updateSource } from '../../../services/source';
import { ocrAllPages } from '../../../components/modals/sourceHelpers';
import { failedOcrPageIndices, mergeOcrRetry } from '../../../components/modals/importRules';
import '../../../styles/components/viewer-notices.css';
import { userFacingMessage } from '../../../i18n/userMessage';

// What an import could not fully do, said where the learner reads: an overview
// PDF that holds only its first pages, and pages whose text recognition failed
// (those can be recognised again here, without re-importing the file).
export default function ImportNotices({ source, pages, onOcrUpdated }) {
  const total = source.ocr_data?.sourcePageCount;
  const kept = pages?.length || 0;
  return (
    <>
      {total > kept && (
        <section className="viewer-notice" aria-label="미리보기 안내">
          <p>전체 {total}페이지 중 앞 {kept}페이지만 담은 미리보기예요.</p>
          <p className="viewer-notice-sub">전체를 학습하려면 원본 열기에서 PDF를 내려받아 &apos;파일 올리기&apos;로 추가해 주세요.</p>
        </section>
      )}
      <OcrRetry source={source} pages={pages} onOcrUpdated={onOcrUpdated} />
    </>
  );
}

function OcrRetry({ source, pages, onOcrUpdated }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const controllerRef = useRef(null);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const failed = failedOcrPageIndices(source.ocr_data).filter(i => pages?.[i]);
  if (!failed.length) return null;

  async function retry() {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError('');
    try {
      const retried = await ocrAllPages(failed.map(i => pages[i]), setStatus, controller.signal);
      const merged = mergeOcrRetry(source.ocr_data, failed, retried);
      await updateSource(String(source.id), { ocr_data: merged }, controller.signal);
      if (controllerRef.current === controller) onOcrUpdated(merged);
    } catch (err) {
      if (err?.name !== 'AbortError' && controllerRef.current === controller) {
        setError(userFacingMessage(err, { fallback: '글자를 다시 인식하지 못했어요. 잠시 후 다시 시도해 주세요.' }));
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
        setStatus('');
      }
    }
  }

  return (
    <section className="viewer-notice" aria-label="글자 다시 인식하기" aria-busy={busy}>
      <p>{failed.map(i => i + 1).join(', ')}페이지는 글자를 인식하지 못해서 단어를 누를 수 없어요.</p>
      <button type="button" className="submit-button" onClick={retry} disabled={busy}>
        {busy ? `글자 인식 중… ${status.match(/\d+\s*\/\s*\d+/)?.[0] || ''}` : '글자 다시 인식하기'}
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
