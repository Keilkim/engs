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
- 위젯 카드의 단어와 뜻은 복습 화면과 같은 규칙(`practiceParts`)으로 만들고, 고르는 순서와 새 카드 수도 복습 화면과 같다(`chooseReviewBatch`, 학습 설정의 새 카드 수). 위젯 진행도는 홈의 `오늘` 게이지와 같은 계산(`progressGauges`)이다.
- AI 분석, PDF/URL/이미지 소스, 하이라이트·메모, 검색.

## 다른 것

| 항목 | 웹 | 앱 (iOS) |
| --- | --- | --- |
| 업데이트 | `main`에 머지하면 Vercel이 배포한다. | 웹 배포가 바로 반영된다. 네이티브 부분(아래 "다시 설치해야 하는 변경")만 Xcode로 다시 설치해야 한다. |
| 인터넷 | 필요하다. | 똑같이 필요하다. 앱 안에 묶인 `dist`(`ios/App/App/public`)는 쓰지 않는다. 위젯만은 인터넷 없이 마지막으로 받은 카드를 보여 준다. |
| 발음 듣기 | 브라우저 Web Speech API (`src/utils/tts.ts`). | iOS 음성 엔진(`@capacitor-community/text-to-speech`, `en-US`). `speakText`·`stopSpeaking`·`isSpeaking`·`canSpeak`은 그대로 쓰고, 앱에 플러그인이 있을 때만 안에서 갈라진다. `onStart`/`onEnd`/`onError`는 웹처럼 한 번씩만 불린다. 실패하면 한 번 다시 시도한다. 무음 스위치를 켠 상태에서 소리가 나는지는 아직 모른다(아래 "아직 확인할 것"). |
| 마이 > `알림` 섹션 | 그리지 않는다. | `매일 복습 알림` 켜기/끄기와 `알림 시간`(기본 꺼짐, 20:00). 이 기기에만 저장한다(`localStorage`의 `orange-dust:review-reminder:v1`). |
| 복습 알림 | 없다. | 켜면 그때 한 번만 알림 권한을 묻는다. 거절하면 꺼진 채로 남고 "설정 앱에서 허용해 주세요" 안내가 뜬다. 정한 시간에 오늘은 "오늘 복습 n개가 기다려요", 다음 날부터는 "오늘의 복습이 기다려요". 오늘 남은 복습이 없거나 시간이 지났으면 오늘 것은 건너뛴다. 앱을 열 때마다 7일치를 다시 짠다(알림 ID 7100–7106). 7일 넘게 앱을 열지 않으면 알림도 멈춘다. 알림을 누르면 복습 화면(`/review`)이 열린다. |
| 앱 아이콘 배지 | 없다. | 오늘 남은 복습 수. 다 하면 사라진다. 앱 시작·다시 앞으로 올 때, 홈의 남은 수가 바뀔 때, 복습 화면을 열 때와 채점할 때마다 고친다. 배지는 알림 권한이 있어야 보이므로 알림을 켠 뒤부터 보인다. |
| 홈 화면 위젯 `오늘 복습` (작게·중간, iOS 17+) | 없다. | 오늘 복습 카드 최대 20장과 오늘 진행도("3/5"와 막대). `뜻 보기`로 뜻과 원형(went → go)을 보고, `몰라요`/`기억나요`로 바로 답한다. 답은 기기에 모아 두었다가 앱이 열리거나 다시 앞으로 올 때 기록한다. 그래서 기록 날짜는 답한 날이 아니라 앱을 연 날이다. 그사이 웹에서 그 카드를 다시 복습했으면 위젯 답은 기록하지 않는다. 위젯 카드를 다 풀었는데 오늘 복습이 남았으면 "나머지는 앱에서 이어가요"가 뜬다. 다 하면 "오늘 복습을 다 했어요". 카드 밖을 누르면 앱의 복습 화면이 열린다. |
| StandBy | 없다. | 같은 `오늘 복습` 위젯. 배경이 빠지면 글자가 커지고, 색조 모드에서는 단색으로 바뀐다. |
| 잠금 화면 위젯 `남은 복습` | 없다. | 직사각형은 "복습 n개 남음"과 다음 단어, 원형은 남은 수 게이지(다 하면 체크). n은 배지와 같은 오늘 남은 복습 전체 수에서 위젯에서 답한 수를 뺀 것이다. 위젯 카드(최대 20장, 새 카드 수 제한 적용)를 다 풀었는데 복습이 남았으면 "앱에서 이어가요"를 보여 준다. |
| 진동 | 뷰어 길게 누르기 미리보기에서 `navigator.vibrate`를 부른다. 아이폰 Safari는 지원하지 않아 울리지 않는다. | 복습 화면에서 답을 누르면 가벼운 햅틱(`@capacitor/haptics`). 뷰어 쪽은 웹과 같은 코드라 앱에서도 울리지 않는다. |
| 앱 열기 링크 | 없다. | `orangedust://<경로>`가 앱을 열고 그 페이지로 간다(`orangedust://review` → `/review`). 위젯이 쓴다. |
| 로그아웃 | 그대로. | 배지를 지우고, 알림 예약을 지우고, 위젯 카드를 비운다. 위젯은 "다 했어요"가 아니라 "앱에서 로그인해 주세요"를 보여 준다(이 문구는 이번 네이티브 변경을 설치한 앱부터. 그 전 앱은 빈 카드를 "다 했어요"로 보여 준다). |
| 로그인 | 이메일, Google, Kakao. | 이메일은 같다. Google은 앱 안 웹뷰 로그인을 막으므로(`disallowed_useragent`) 따로 처리해야 한다. 아직 정하지 않았다. Kakao도 확인이 필요하다. |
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

앱과 위젯은 App Group `group.app.orangedust.engs`의 UserDefaults로 이야기한다. JSON 형태는 JS(`src/native/deck.js`)와 Swift(`ios/App/Shared/ReviewDeckStore.swift`)가 같다.

- `deck`: 앱이 쓰고 위젯이 읽는다.

  ```json
  {
    "cards": [{ "reviewId": "", "annotationId": "", "word": "", "lemma": "", "definition": "", "kind": "word" }],
    "progress": { "done": 0, "target": 0 },
    "dueCount": 0,
    "signedIn": true,
    "updatedAt": "ISO 시각"
  }
  ```

  `kind`는 `word` 또는 `pattern`(문장의 표현들을 " · "로 이은 카드)이다. id는 모두 문자열이다. `reviewId`나 `word`가 빈 카드는 위젯이 버린다.

  `dueCount`는 오늘 남은 복습 전체 수(배지와 같은 수)다. `cards`는 그중 최대 20장이고 새 카드 수 제한도 받으므로 더 적을 수 있다. 위젯의 남은 수는 `dueCount`에서 위젯에서 답한 deck 카드 수를 뺀 것이다. `cards`를 다 풀었는데 남은 수가 있으면 "앱에서 이어가요"를, 0이면 "다 했어요"를 보여 준다. `signedIn: false`는 로그아웃해서 비운 deck이다. 두 필드가 없으면(이 필드 전에 쓴 deck) 위젯은 `dueCount`를 `cards` 수로, `signedIn`을 `true`로 읽는다. 옛 앱의 Swift는 두 필드를 모르고 무시한다.

- `pendingAnswers`: 위젯이 쓰고 앱이 읽는다.

  ```json
  { "answers": [{ "reviewId": "", "correct": true, "at": "2026-11-29T10:00:00.000Z" }] }
  ```

  같은 카드를 두 번 눌러도 첫 답만 남는다.

- 위젯만 쓰는 키: `deckWrittenAt`(deck을 쓴 시각. 다른 날 쓴 deck이면 진행도를 0부터 센다), `revealedReviewId`(뜻을 펼친 카드). JS는 이 둘을 읽거나 쓰지 않는다.

네이티브 플러그인 `ReviewWidget`(Swift, `ios/App/App/ReviewWidgetPlugin.swift`, `MainViewController`에서 등록)이 이 일을 한다. JS는 아래 네 이름을 그대로 확인하고 부른다.

| 메서드 | 받는 것 | 돌려주는 것 | 하는 일 |
| --- | --- | --- | --- |
| `setDeck` | `{ cards, progress, dueCount, signedIn, updatedAt }` | `{ count }` | `deck`을 쓰고 모든 위젯을 다시 그린다. `dueCount`, `signedIn`은 없어도 된다. |
| `getPendingAnswers` | 없음 | `{ answers }` | 위젯에서 한 답을 돌려준다. |
| `clearPendingAnswers` | `{ reviewIds: string[] }` | 없음 | 받은 id의 답만 지운다. `reviewIds`가 없으면 거절해 실수로 다 지우지 않는다. |
| `setBadge` | `{ count }` | 없음 | 배지 숫자. 0이면 지운다. 권한이 없으면 iOS가 무시한다. |

앱이 열리거나 다시 앞으로 올 때(`src/native/surfaces.js`의 `refresh`):

1. `getPendingAnswers`로 답을 읽어 오래된 것부터 카드마다 한 번 기록한다. 이미 다른 곳에서 넘어간 카드는 건너뛰어 SM-2를 두 번 진행하지 않는다. 다음 복습일이 오늘보다 뒤이거나, 카드의 `last_reviewed`가 위젯에서 답한 시각(`at`)과 같거나 그 뒤이면 "이미 기록됨"이다(`updateReviewResult(id, correct, { answeredAt })`, 규칙은 `reviewAlreadyRecorded`). 그래서 위젯에서 답한 뒤 앱을 열기 전에 웹에서 같은 카드를 다시 복습했으면, 다음 날 앱을 열어도 위젯 답이 한 번 더 진행되지 않는다. 복습에서 빠진 카드는 버린다. 오프라인이나 오류로 못 쓴 답은 다음에 다시 한다.
2. 배지, 알림, `setDeck`(새 카드와 서버 진행도)을 다시 맞춘다.
3. 그다음에 처리한 답만 `clearPendingAnswers`로 지운다.

위젯은 아직 남은 답의 카드는 보여 주지 않고, 진행도는 `progress.done`에 "지금 deck에 있는 카드의 남은 답"만 더한다. 그래서 이 순서면 답한 카드가 다시 나오거나 두 번 세지지 않는다.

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
| 앱 열기 scheme | `orangedust` | `ios/App/App/Info.plist`의 `CFBundleURLSchemes`, `ios/App/ReviewWidgetExtension/ReviewWidgetModel.swift`의 `ReviewLinks` |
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

- 실제 아이폰이나 시뮬레이터에서 앱을 열어 본 적이 없다. 빌드만 확인했다. 첫 설치 때 볼 것: 발음, 알림 켜기와 권한 창, 배지, 위젯 답이 기록되는지, 위젯을 눌렀을 때 복습 화면이 열리는지, 로그아웃 뒤 위젯 문구, 위젯 카드를 다 푼 뒤 "앱에서 이어가요".
- 무음 스위치를 켠 채 발음 듣기를 눌러 소리가 나는지. JS는 `category: 'playback'`을 넘기지만, 설치된 `@capacitor-community/text-to-speech` 8.x의 iOS 코드는 이 값을 쓰지 않고 오디오 세션도 정하지 않는다(`usesApplicationAudioSession = false`). 소리가 안 나면 네이티브 쪽에서 오디오 세션을 `.playback`으로 정해야 한다(플러그인을 감싸거나 고친다). 그때까지 "무음에서도 들린다"고 말하지 않는다.
- 앱에서 Google·Kakao 로그인을 어떻게 할지
- 앱 웹뷰에서 음성 입력이 되는지
- `target="_blank"` 링크가 앱에서 어디로 열리는지
- 앱 아이콘과 시작 화면이 아직 Capacitor 기본 그림이다. App Store에 올리기 전에 바꾼다.
