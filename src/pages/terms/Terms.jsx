import { useLocation, useNavigate } from 'react-router-dom';
import { TranslatableText } from '../../components/translatable';

export default function Terms() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <div className="legal-screen">
      <header className="legal-header">
        <button className="back-button" onClick={() => (location.key !== 'default' ? navigate(-1) : navigate('/register', { replace: true }))}>
          <TranslatableText textKey="nav.back">Back</TranslatableText>
        </button>
        <h1><TranslatableText textKey="terms.title">Terms of Service</TranslatableText></h1>
        <span style={{ width: 40 }} />
      </header>

      <main className="legal-content">
        <p className="legal-updated">최종 수정일: 2026년 7월 4일</p>

        <h2>1. 약관 동의</h2>
        <p>
          오렌지 더스트(이하 &lsquo;서비스&rsquo;)에 가입하거나 서비스를 이용하면 이 이용약관에
          동의한 것으로 봐요. 동의하지 않는다면 서비스를 이용하지 말아 주세요.
        </p>

        <h2>2. 서비스 소개</h2>
        <p>
          오렌지 더스트는 개인용 영어 학습 도구예요. 학습 자료(PDF, 이미지, 웹페이지, 유튜브 영상)를
          추가하고, 글에 표시하거나 메모하고, 단어를 저장해 간격 반복으로 복습할 수 있어요.
        </p>

        <h2>3. 계정</h2>
        <p>
          로그인 정보를 안전하게 지키는 일과 내 계정에서 일어나는 모든 활동은 이용자에게 책임이
          있어요. 가입할 때는 정확한 정보를 입력해 주세요.
        </p>

        <h2>4. 내 자료</h2>
        <p>
          올린 자료의 소유권은 이용자에게 있어요. 서비스에 추가하는 자료를 쓸 권리가 있는지
          확인하고, 관련 저작권법을 지키는 일은 이용자의 책임이에요.
        </p>

        <h2>5. 올바른 이용</h2>
        <p>
          서비스를 방해하거나, 다른 이용자의 데이터에 접근하려 하거나, 불법적인 목적으로 쓰는 등
          서비스를 잘못 사용하지 않는 데 동의해요.
        </p>

        <h2>6. 계정 삭제</h2>
        <p>
          설정에서 언제든 계정을 삭제할 수 있어요. 계정을 삭제하면 학습 데이터가 데이터베이스에서
          영구히 지워져요.
        </p>

        <h2>7. 책임의 한계</h2>
        <p>
          서비스는 &lsquo;있는 그대로&rsquo; 제공되며 어떤 종류의 보증도 하지 않아요. AI가 만든 번역과
          설명에는 틀린 내용이 있을 수 있으니 확정된 정보로 믿지 말아 주세요.
        </p>

        <h2>8. 약관 변경</h2>
        <p>
          이 약관은 때때로 바뀔 수 있어요. 변경 내용이 적용된 뒤에도 서비스를 계속 이용하면 바뀐
          약관에 동의한 것으로 봐요.
        </p>

        <h2>9. 문의</h2>
        <p>이 약관에 대한 궁금한 점은 오렌지 더스트 팀에 보내 주세요.</p>
      </main>
    </div>
  );
}
