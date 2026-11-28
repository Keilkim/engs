import { lazy, Suspense, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import '../../../styles/components/viewer-notices.css';

const AddSourceModal = lazy(() => import('../../../components/modals/AddSourceModal'));

// A YouTube video saved before link detection was fixed is stored as a page
// screenshot. Re-adding it through the normal YouTube import (metadata, captions,
// Whisper fallback) creates a NEW video source; this row and its image-anchored
// notes stay as they are, because they can't map onto caption lines.
export default function LegacyVideoNotice({ media }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  return (
    <section className="viewer-notice" aria-label="영상으로 다시 열기">
      <p>이 영상은 예전에 화면 캡처로 저장됐어요. 영상으로 다시 열면 자막과 함께 보면서 단어를 학습할 수 있어요.</p>
      <p className="viewer-notice-sub">새 자료로 추가돼요. 지금 보는 캡처와 여기 저장한 단어는 그대로 남으니, 필요 없으면 삭제해도 돼요.</p>
      <button type="button" className="submit-button" onClick={() => setOpen(true)}>영상으로 다시 열기</button>
      {open && (
        <Suspense fallback={null}>
          <AddSourceModal
            isOpen
            onClose={() => setOpen(false)}
            onSuccess={saved => { if (saved?.id) navigate(`/youtube/${saved.id}`); }}
            initialUrl={media.canonicalUrl}
            initialKind="youtube"
          />
        </Suspense>
      )}
    </section>
  );
}
