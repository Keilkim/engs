import { useLocation, useNavigate } from 'react-router-dom';
import { TranslatableText } from '../../components/translatable';

export default function Privacy() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <div className="legal-screen">
      <header className="legal-header">
        <button className="back-button" onClick={() => (location.key !== 'default' ? navigate(-1) : navigate('/register', { replace: true }))}>
          <TranslatableText textKey="nav.back">Back</TranslatableText>
        </button>
        <h1><TranslatableText textKey="privacy.title">Privacy Policy</TranslatableText></h1>
        <span style={{ width: 40 }} />
      </header>

      <main className="legal-content">
        <p className="legal-updated">최종 수정일: 2026년 12월 6일</p>

        <h2>1. 수집하는 정보</h2>
        <p>
          가입할 때 이메일 주소와 닉네임을 받아요. 오렌지 더스트를 이용하는 동안에는 추가한 학습
          자료, 표시와 메모, 저장한 단어, 대화 기록, 학습 기록을 저장해요.
        </p>

        <h2>2. 정보를 쓰는 곳</h2>
        <p>
          정보는 서비스를 제공하는 데만 써요. 로그인 확인, 학습 자료 저장과 표시, 번역과 설명 생성,
          간격 반복 복습 일정에 쓰여요.
        </p>

        <h2>3. 함께 쓰는 외부 서비스</h2>
        <p>
          로그인, 데이터베이스, 파일 저장에는 Supabase를 쓰고, 분석하려고 고른 글의 번역과 설명은
          AI 서비스로 만들어요. 이 기능에 꼭 필요한 데이터만 전달해요.
        </p>
        <p>
          iPhone 위젯에서 말한 답은 기기 안에서 텍스트로 바꿔요. 최신 앱에서 Google Gemini 채점에
          동의하면 문제와 정답, 답변 텍스트를 Google Gemini에 보내요. 녹음 음성은 기기 안에서만 처리해요.
        </p>
        <p>
          이전 버전 중에는 Apple Intelligence로만 채점하는 앱과, 기기 채점이 어려울 때 동의를 받아
          Google Gemini로 채점하는 앱이 있어요. 마이의 ‘위젯 음성 채점’에서 이 기기의 채점 방식을
          확인하고 동의를 철회할 수 있어요.
        </p>

        <h2>4. 보관과 삭제</h2>
        <p>
          데이터는 계정이 있는 동안 보관해요. 설정의 &lsquo;회원 탈퇴&rsquo;로 언제든 학습 데이터를
          영구히 지울 수 있어요.
        </p>

        <h2>5. 데이터 보호</h2>
        <p>
          인프라 제공 업체가 제공하는 업계 표준 보호 조치로 데이터를 지켜요. 다만 완벽하게 안전한
          전송이나 저장 방식은 없어서, 절대적인 안전을 보장할 수는 없어요.
        </p>

        <h2>6. 아동의 개인정보</h2>
        <p>
          서비스는 만 14세 미만 아동을 대상으로 하지 않으며, 아동의 개인정보를 알면서 수집하지 않아요.
        </p>

        <h2>7. 방침 변경</h2>
        <p>
          이 개인정보 처리방침은 때때로 바뀔 수 있어요. 중요한 변경은 위의 &lsquo;최종 수정일&rsquo;로
          알려 드려요.
        </p>

        <h2>8. 문의</h2>
        <p>개인정보에 대한 궁금한 점은 오렌지 더스트 팀에 보내 주세요.</p>
      </main>
    </div>
  );
}
