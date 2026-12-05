# 웹 버전과 앱 버전의 차이

## 먼저 지킬 것: 웹과 앱이 갈라지지 않게

1. **코드는 하나다.** 앱(iOS)은 화면을 따로 갖지 않는다. Capacitor 껍데기가 웹 배포본(`https://engs-red.vercel.app`, `capacitor.config.ts`의 `server.url`)을 그대로 띄운다. 홈, 내 서재, 내 단어장, 복습, 검색, 마이 같은 공통 부분은 웹과 앱이 같은 코드, 같은 배포본이다. `main`에 머지해 Vercel이 배포하면 웹과 앱이 함께 바뀐다.
2. **앱 전용 코드는 두 곳에만 둔다.**
   - `src/native/**`: 앱 기능을 부르는 JS (발음, 알림, 배지, 위젯, 진동, 앱 열기 링크).
   - `ios/**`: Swift 코드, 위젯, 권한 문구, 아이콘, Xcode 설정.
3. **공통 코드는 `src/native/index.js`로만 앱 기능을 부른다.** 이 파일의 함수는 모두
   - 웹에서는 아무것도 하지 않는다(또는 "없음"을 돌려준다). 웹 동작은 앱 작업 전과 같다.
   - 플러그인을 쓰는 순간에만 불러온다(`import()`). 웹 첫 번들에는 앱 판별 코드 몇 줄만 들어가고, Capacitor 코드는 웹에서 받지도 실행하지도 않는다.
   - 부르기 전에 **설치된 앱에 그 플러그인과 메서드가 있는지** 확인한다(`src/native/platform.js`의 `isPluginAvailable(name, method)`). 앱이 알려 주는 목록(`Capacitor.PluginHeaders`)에 이름이 있어야만 부른다.
4. **남는 위험은 "새 웹 + 옛 앱" 하나다.** 웹은 푸시하면 바로 새 버전이 되지만 앱의 네이티브 부분은 다시 설치해야 바뀐다. 새 웹 코드가 옛 앱에 없는 기능을 부르면 3번의 확인에서 걸러져 오류 없이 웹 방식으로 동작한다(발음은 브라우저 음성, 위젯·배지·알림은 그냥 없음).
5. **자동 테스트가 지킨다** (`npm test`).
   - `src/native/boundary.test.mjs`
     - `src/native/` 밖의 코드가 `@capacitor/*`, `@capacitor-community/*`를 어떤 방식으로든(정적 import, re-export, `import()`, `require`) 부르면 실패한다.
     - 공통 코드가 `src/native/index.js` 말고 다른 `src/native/*` 파일을 부르면 실패한다.
     - `src/native/` 안에서도 `platform.js`의 `import()`만 플러그인을 부를 수 있다.
     - 웹 환경에서 `index.js`의 모든 함수를 불러 보고, 플러그인·Capacitor·앱 전용 동기화 모듈 중 하나라도 불러오면 실패한다. `index.js`에 함수를 새로 내보내고 이 테스트에 넣지 않아도 실패한다.
   - `src/native/native.test.mjs`: 옛 앱(플러그인이나 메서드가 없음)에서의 대체 동작, 발음 콜백 약속, 알림 계획, 위젯 카드, 위젯 답 기록이 두 번 되지 않는지(웹에서 먼저 다시 복습한 카드 포함), 앱 열기 링크.

새 앱 기능을 더할 때는 `src/native/`에 함수를 만들고 `index.js`로 내보낸 뒤, 웹에서 하는 일과 옛 앱에서 하는 일을 이 문서의 표에 적는다.

## 똑같은 것

- 화면, 문구, 라우팅(`src/pages/**`). 앱도 같은 Vercel 배포본을 불러온다.
- 계정과 데이터. 같은 Supabase 프로젝트를 쓴다. 웹에서 한 복습이 앱에도 그대로 보이고, 그 반대도 같다.
- 복습 일정(SM-2), 기록, 통계. 위젯에서 한 답도 앱이 열릴 때 복습 화면과 같은 함수(`updateReviewResult`, `recordReviewStats`)로 기록한다.
- 위젯 카드의 단어와 뜻은 복습 화면과 같은 규칙(`practiceParts`)으로 만들고, 첫 묶음과 두 가지 뜻 보기는 복습 화면의 `chooseBatch`와 `choiceOptions`를 쓴다. 홈 화면 위젯은 예정된 복습의 첫 단어부터 보여 준다. 잠금 화면 원형 위젯의 진행도는 홈의 `오늘` 게이지와 같은 계산(`progressGauges`)이다.
- AI 분석, PDF/URL/이미지 소스, 하이라이트·메모, 검색.

## 다른 것

| 항목 | 웹 | 앱 (iOS) |
| --- | --- | --- |
| 업데이트 | `main`에 머지하면 Vercel이 배포한다. | 웹 배포가 바로 반영된다. 네이티브 부분(아래 "다시 설치해야 하는 변경")만 Xcode로 다시 설치해야 한다. |
| 인터넷 | 필요하다. | 앱 화면은 웹 배포본을 불러온다. 위젯은 오프라인에서도 마지막으로 받은 카드로 연습할 수 있다. Google Gemini 음성 채점과 계정 동기화에는 인터넷이 필요하다. |
| 발음 듣기 | 브라우저 Web Speech API (`src/utils/tts.ts`). | iOS 음성 엔진(`@capacitor-community/text-to-speech`, `en-US`). `speakText`·`stopSpeaking`·`isSpeaking`·`canSpeak`은 그대로 쓰고, 앱에 플러그인이 있을 때만 안에서 갈라진다. `onStart`/`onEnd`/`onError`는 웹처럼 한 번씩만 불린다. 실패하면 한 번 다시 시도한다. 무음 스위치를 켠 상태에서 소리가 나는지는 아직 모른다(아래 "아직 확인할 것"). |
| 마이 > `알림` 섹션 | 그리지 않는다. | `매일 복습 알림` 켜기/끄기와 `알림 시간`(기본 꺼짐, 20:00). 이 기기에만 저장한다(`localStorage`의 `orange-dust:review-reminder:v1`). |
| 복습 알림 | 없다. | 켜면 그때 한 번만 알림 권한을 묻는다. 거절하면 꺼진 채로 남고 "설정 앱에서 허용해 주세요" 안내가 뜬다. 정한 시간에 오늘은 "오늘 복습 n개가 기다려요", 다음 날부터는 "오늘의 복습이 기다려요". 오늘 남은 복습이 없거나 시간이 지났으면 오늘 것은 건너뛴다. 앱을 열 때마다 7일치를 다시 짠다(알림 ID 7100–7106). 7일 넘게 앱을 열지 않으면 알림도 멈춘다. 알림을 누르면 복습 화면(`/review`)이 열린다. |
| 앱 아이콘 배지 | 없다. | 오늘 남은 복습 수. 다 하면 사라진다. 앱 시작·다시 앞으로 올 때, 홈의 남은 수가 바뀔 때, 복습 화면을 열 때와 채점할 때마다 고친다. 배지는 알림 권한이 있어야 보이므로 알림을 켠 뒤부터 보인다. |
| 홈 화면 위젯 `오늘 복습` (작게·중간, iOS 17+) | 없다. | 단어 아래에 ‘모르겠음’, ‘말하기’, ‘카드보기’가 있다. 모르겠음은 다시 복습한다. 처음에는 ‘앱에서 설정’을 눌러 마이크와 음성 인식을 허용하고 Google Gemini에 답변 텍스트를 보내는 데 동의한다. 설정을 마치면 홈 화면으로 돌아간다. 채점 연결이 만료되면 위젯에서 갱신을 시도하고, 앱에서 조치가 필요한 경우에는 ‘앱에서 설정’을 표시한다. iOS 17에서는 ‘앱에서 말하기’가 앱을 연다. iOS 18 이상에서는 홈 위젯에서 ‘말하기’를 누르면 녹음 상태가 보이고, 목소리가 들어오면 ‘말소리 감지됨’이 표시된다. 위젯이나 잠금 화면의 실시간 현황에서 ‘음성 보내기’를 누르면 채점이 시작된다. 다이내믹 아일랜드에는 짧은 녹음 상태가 표시되고, 보내는 동안에는 작은 종이비행기가 움직인다. 먼저 녹음이 끝나면 인식된 답변을 기기 메모리에 최대 45초간 보관한다. iPhone에서 한국어 음성을 글로 바꾸고, 문제와 정답, 답변 텍스트를 서버로 보내 채점한다. 기준 뜻을 그대로 답하면 바로 10점이며, 동의어나 바꿔 말한 답은 Gemini가 의미를 평가한다. 채점을 사용할 수 없으면 카드보기로 연습할 수 있다. 점수 범위는 0~10점 정수다. 8점 이상이면 정답으로, 7점 이하면 다시 복습하도록 기록한다. 카드보기는 두 뜻을 골라보거나 정답을 읽는 무점수 연습이다. 문장에 표현이 여러 개면 하나씩 연습한다. 예정된 카드 다음에는 저장한 단어가 순환하고, 연습할 단어가 없으면 웹의 샘플 세 단어가 나온다. 추가 연습은 복습 일정과 통계에서 제외한다. |
| StandBy | 없다. | 같은 `오늘 복습` 위젯. 배경이 빠지면 글자가 커지고, 색조 모드에서는 단색으로 바뀐다. |
| 잠금 화면 위젯 `남은 복습` | 없다. | 예정된 복습 중에는 남은 수와 다음 단어(원형은 게이지), 추가 연습 중에는 단어와 연습 표시(원형은 반복 아이콘)를 보여 준다. |
| 진동 | 뷰어 길게 누르기 미리보기에서 `navigator.vibrate`를 부른다. 아이폰 Safari는 지원하지 않아 울리지 않는다. | 복습 화면에서 답을 누르면 가벼운 햅틱(`@capacitor/haptics`). 뷰어 쪽은 웹과 같은 코드라 앱에서도 울리지 않는다. |
| 앱 열기 링크 | 없다. | `orangedust://<경로>`가 앱을 열고 그 페이지로 간다(`orangedust://review` → `/review`). 위젯이 쓴다. |
| 로그아웃 | 그대로. | 배지와 알림 예약, 위젯의 카드를 비우고 위젯에 ‘로그인’을 표시한다. 아직 앱에서 계정 상태를 받지 못한 위젯에는 ‘앱과 연결하기’가 보인다. |
| 로그인 | 이메일, Google, Kakao. | 위젯에서 열어도 앱과 같은 로그인 방법을 고른다. Google이나 카카오를 고르면 iOS 시스템 인증 창이 열리고 인증을 마치면 닫힌다. 이미 로그인한 계정은 곧바로 카드를 동기화한다. |
| 비밀번호 재설정 | 메일 링크가 웹 `/forgot-password`를 연다. | 링크가 웹 주소라 Safari에서 열린다. 재설정은 웹에서 마치고 앱으로 돌아와 로그인한다. |
| 음성 입력 (`useVoiceInput`, `usePracticeAudio`) | 브라우저가 `SpeechRecognition`을 지원할 때만 보인다. | 마이크·음성 인식 권한 문구는 넣었다. 앱 웹뷰에서 실제로 되는지는 아직 확인하지 않았다. |
| 새 창 링크 (약관, 원문 열기 등 `target="_blank"`) | 새 탭으로 연다. | 앱 밖(Safari)으로 열리는지 확인이 필요하다. |
| 파일·사진 추가 | 브라우저 파일 선택. | 같은 `<input type="file">`이 iOS 선택 창을 연다. 카메라·사진 보관함 권한 문구를 넣었다. |

## 코드에서 지키는 것

- 앱인지는 `isNativeApp()` 하나로, 기능이 있는지는 `isPluginAvailable(name, method)` 하나로 판단한다. 특정 단어·기기·버전을 나열해 갈라치지 않는다.
- 앱에서만 보이는 화면(마이 > 알림)은 그 기능이 설치된 앱에 있을 때만 그린다(`reminderSupported()`).
- 플러그인 호출(`callPlugin`)은 절대 던지지 않는다. 없거나 실패하면 정해 둔 대체값을 돌려준다.
- 앱 전용 동기화(`src/native/reviewSync.js`)는 앱 안에서만 불러오는 별도 파일이다.

## 앱과 위젯이 주고받는 데이터

카드보기를 누르면 작은 위젯과 가로 위젯 모두 두 뜻을 위아래에 함께 표시한다. 읽은 뜻을 누르면 바로 답한다. 긴 보기가 같은 말로 시작하면 서로 달라지는 부분을 먼저 보여 준다. 전체 문구가 궁금할 때는 ‘더 읽기’를 누른다. 어느 부분을 읽는 동안에도 두 뜻을 고를 수 있다. 정답 설명은 화살표로 끝까지 읽을 수 있다.

앱과 위젯은 App Group `group.app.orangedust.engs` 안의 `widget-review.json`을 공유한다. 두 프로세스는 `NSFileCoordinator`로 쓰기 순서를 맞추고 파일을 원자적으로 교체한다. 처음 쓸 때 이전 UserDefaults의 카드와 미전송 답을 읽어 옮긴다.

| 데이터 | 내용 |
| --- | --- |
| `deck` | 계정 ID, 예정된 `cards`, 추가 연습용 `practiceCards`, 샘플 여부, 오늘 진행도와 동기화 시각. 한 카드에 표현이 여러 개면 `parts`로 보내고, 각 표현에는 뜻과 선택지로 쓸 다른 뜻을 담는다. |
| `practice` | 마지막으로 마친 카드, 현재 표현과 답변 단계, 읽고 있는 쪽. 버튼은 화면에 보인 차례의 토큰으로만 동작한다. |
| `answers` | 예정된 카드의 `reviewId`, 정답 여부, 답한 시각과 계정 ID. 문장은 모든 표현을 마치면 한 번 기록한다. |

앱을 열면 `ReviewWidget.setAccount`로 계정을 맞추고 `getPendingAnswers({userId})`로 미전송 답을 읽는다. `updateReviewResult`가 이미 처리한 카드를 확인하고 새로 기록한 답만 통계에 반영한다. `setDeck`으로 다음 카드와 진행도를 저장한 뒤 `clearPendingAnswers`로 처리한 답만 지운다. 오프라인이거나 저장에 실패한 답은 다음에 다시 동기화한다. 배지는 `setBadge`로 오늘 남은 복습 수를 받는다.

웹은 설치된 앱이 `getVoiceSessionRequest`와 `finishVoiceSession`을 모두 제공할 때만 채점 인증을 연결한다. 빌드 9의 `getVoiceConsent`는 `gradingProvider`를 `gemini`로 알려 준다. 이 값이 없는 빌드 5·6은 기기 채점이 불가능할 때 Gemini를 사용하고, 인증 메서드가 없는 빌드 7·8은 Apple Intelligence로만 채점한다. 마이의 동의 안내도 설치된 앱의 방식에 맞춘다.

## 위젯 로그인

위젯의 `orangedust://login?from=widget`은 앱의 일반 로그인 화면을 연다. 기존 세션이 있거나 로그인을 마치면 `/widget-login`에서 카드를 동기화한다. 이전 위젯의 `orangedust://widget-login` 링크도 같은 로그인 화면으로 이어진다. 소셜 로그인을 고르면 `NativeAuth.authenticate`가 시스템 인증 창을 열고 Supabase가 웹의 `/ios-auth.html`로 돌려보낸다. 이 페이지는 일회용 코드 또는 오류를 `orangedust://auth/callback`으로 전달한다. 앱은 메모리에 둔 PKCE 검증값으로 코드를 교환하고 기존 자동 로그인 설정에 맞춰 세션을 저장한다.

위젯 마이크에서 연 인증은 `/widget-login?voice=1`로 돌아온다. 마이크 권한과 동의가 있으면 채점 권한만 갱신한다. 처음 설정하는 경우에는 같은 계정의 현재 카드에서 권한을 요청한다. iOS 26 이상에서 지원하는 기기는 한국어 `SpeechTranscriber`로 실시간 전사하며, 모델을 준비하는 동안 기존 기기 내 인식기를 사용한다.

운영 주소 `https://engs-red.vercel.app/ios-auth.html`은 Supabase Auth의 Site URL과 같은 출처이거나 허용된 Redirect URL이어야 한다. 미리보기 도메인을 쓰는 경우에도 해당 도메인의 정확한 반환 주소를 허용한다.

## 개발: 아이폰에 설치하기 (USB)

처음 한 번:

1. `npm install`, `npm run build`, `npx cap sync ios`.
2. Xcode에서 `ios/App/App.xcodeproj`를 연다.
3. 왼쪽에서 `App` 프로젝트 → 타깃 `App` → `Signing & Capabilities` → `Automatically manage signing`을 켜고 `Team`에서 유료 개발자 팀을 고른다.
4. 타깃 `ReviewWidgetExtension`도 같은 팀을 고른다.
5. 두 타깃 모두 `App Groups`에 `group.app.orangedust.engs`가 체크되어 있는지 본다(entitlements 파일에 이미 적어 두었다). 빨간 경고가 있으면 체크를 껐다 켜면 Xcode가 팀에 등록한다.
6. 아이폰을 USB로 연결하고 "이 컴퓨터를 신뢰"를 누른다.
7. 아이폰 `설정 → 개인정보 보호 및 보안 → 개발자 모드`를 켜고 재시동한다. 이 메뉴는 Xcode에 한 번 연결한 뒤에 보인다.
8. Xcode 위쪽 기기 목록에서 아이폰을 고르고 Run(▶)을 누른다. "신뢰하지 않는 개발자"가 뜨면 `설정 → 일반 → VPN 및 기기 관리`에서 신뢰한다.
9. 위젯은 홈 화면을 길게 눌러 `편집 → 위젯 추가 → Orange Dust`에서 넣는다. 잠금 화면 위젯은 잠금 화면을 길게 눌러 `사용자화`에서 넣는다. StandBy는 충전 중에 가로로 세워 두면 나온다.

시뮬레이터로 빌드만 확인할 때:

```sh
cd ios/App && xcodebuild -project App.xcodeproj -scheme App -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO -quiet build
```

앱은 iOS 15 이상, 위젯은 iOS 17 이상이다(위젯 버튼이 iOS 17 기능이다). iOS 15–16에서는 위젯 없이 나머지가 동작한다.

## 앱 식별자를 바꿀 때

Bundle ID나 App Group 이름이 이미 쓰이고 있으면(Xcode가 "is not available" 등으로 알려 준다) 아래를 같은 새 값으로 바꾼 뒤 `npx cap sync ios`를 한다.

| 이름 | 지금 값 | 바꿀 곳 |
| --- | --- | --- |
| 앱 Bundle ID | `app.orangedust.engs` | `capacitor.config.ts`의 `appId`, Xcode 타깃 `App`의 Bundle Identifier |
| 위젯 Bundle ID | `app.orangedust.engs.ReviewWidget` | Xcode 타깃 `ReviewWidgetExtension`의 Bundle Identifier. 반드시 `<앱 Bundle ID>.` 로 시작해야 한다. |
| App Group | `group.app.orangedust.engs` | `ios/App/App/App.entitlements`, `ios/App/ReviewWidgetExtension/ReviewWidgetExtension.entitlements`, `ios/App/Shared/ReviewDeckStore.swift`의 `appGroup` |
| 앱 열기 scheme | `orangedust` | 앱의 `Info.plist`, `ReviewWidgetModel.swift`, `NativeAuthPlugin.swift`, `public/ios-auth.html`, `src/native/links.js` |
| 앱 이름 | `Orange Dust` | `capacitor.config.ts`의 `appName` |

## 다시 설치해야 하는 변경과 푸시만 하면 되는 변경

| 푸시만 하면 된다 (웹과 앱에 함께 반영) | 앱을 다시 빌드·설치해야 한다 |
| --- | --- |
| `src/**` 전부. 화면, 문구, 스타일, 서비스, 그리고 `src/native/**`의 JS(플러그인을 언제, 어떻게 부를지)까지. | `ios/**`의 Swift 코드: `ReviewWidget` 플러그인, `MainViewController`, 위젯(`ReviewWidgetExtension`, `Shared`) |
| `public/`, `api/`, Vercel 설정 | Capacitor 플러그인 추가·업데이트(npm 패키지의 네이티브 부분). `npm install` 뒤 `npx cap sync ios` |
| | `Info.plist`(권한 문구, URL scheme), entitlements, 아이콘·시작 화면(`Assets.xcassets`) |
| | `capacitor.config.ts`(`server.url`, `appId` 등). 바꾼 뒤 `npx cap sync ios` |

새 네이티브 기능은 이 순서로 넣는다.

1. Swift나 플러그인을 넣고 앱을 다시 설치한다.
2. `src/native/`에서 `isPluginAvailable(이름, 메서드)`로 확인하고 부른다. 옛 앱에서는 웹 방식으로 동작해야 한다.
3. 웹을 푸시한다. 옛 앱을 쓰는 사람은 조용히 예전처럼 쓰고, 새 앱을 깐 사람만 새 기능을 본다.

배포 전 웹 코드를 앱에서 보고 싶으면 `capacitor.config.ts`의 `server.url`을 잠깐 Vercel 미리보기 주소로 바꾸고 `npx cap sync ios` 뒤 Run 한다. 이 변경은 커밋하지 않는다.

`ios/`는 Vercel 배포에서 빠진다(`.vercelignore`). `ios/App/App/public`은 `cap sync`가 복사한 빌드라 git과 lint에서 빠진다.

## 아직 확인할 것

- 실제 아이폰에서 발음, 알림 권한, 배지와 잠금 화면 위젯을 확인한다.
- 무음 스위치를 켠 채 발음 듣기를 눌러 소리가 나는지. JS는 `category: 'playback'`을 넘기지만, 설치된 `@capacitor-community/text-to-speech` 8.x의 iOS 코드는 이 값을 쓰지 않고 오디오 세션도 정하지 않는다(`usesApplicationAudioSession = false`). 소리가 안 나면 네이티브 쪽에서 오디오 세션을 `.playback`으로 정해야 한다(플러그인을 감싸거나 고친다). 그때까지 "무음에서도 들린다"고 말하지 않는다.
- 실제 Google 계정 선택과 Kakao 로그인
- 앱 웹뷰에서 음성 입력이 되는지
- `target="_blank"` 링크가 앱에서 어디로 열리는지
- 시작 화면에는 Capacitor 기본 그림이 남아 있다.
