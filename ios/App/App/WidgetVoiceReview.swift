import SwiftUI
import WidgetKit
import ActivityKit

/// Presented only by the microphone intent. Opening the app normally never starts recording.
@MainActor
struct WidgetVoiceReview: View {
    let requestedID: String
    let requestedToken: String
    var onHomeSetupReady: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var capture = WidgetSpeechCapture()
    @State private var turn: WidgetTurn?
    @State private var ownerID: String?
    @State private var consent = false
    @State private var score: Int?
    @State private var spoken = ""
    @State private var message: String?
    @State private var gradeTask: Task<Void, Never>?
    @State private var resultToken: String?
    @State private var settingUp: Task<Void, Never>?
    @State private var homeReady = false
    @State private var opened = false

    private let orange = Color(red: 244 / 255, green: 119 / 255, blue: 22 / 255)

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                if consent, let ownerID {
                    Menu {
                        Button("음성 채점 동의 철회") {
                            stopSession()
                            WidgetVoiceConsent.revoke(for: ownerID)
                            consent = false
                            dismiss()
                        }
                    } label: { Image(systemName: "ellipsis.circle").padding(12) }
                    .accessibilityLabel("음성 채점 설정")
                }
                Spacer()
                if !homeReady {
                    Button { dismiss() } label: { Image(systemName: "xmark").padding(12) }
                        .accessibilityLabel("닫기")
                }
            }
            .font(.headline).foregroundStyle(.secondary)
            ScrollView {
                VStack(spacing: 20) {
                    if let turn {
                        Text(verbatim: turn.prompt.word)
                            .font(.largeTitle.bold()).multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
                        if homeReady {
                            Image(systemName: "checkmark.circle").font(.largeTitle).foregroundStyle(orange)
                                .accessibilityHidden(true)
                            Text("홈 화면으로 돌아가 위젯에서 말하기").font(.headline)
                                .multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
                            Text("화면 맨 아래에서 위로 쓸어 올리세요. 홈 버튼이 있는 iPhone은 홈 버튼을 누르세요.")
                                .multilineTextAlignment(.center).foregroundStyle(.secondary)
                            Text("위젯에서 ‘말하기’를 누르고 뜻을 말한 뒤 ‘음성 보내기’를 누르세요.")
                                .multilineTextAlignment(.center)
                            Button("앱 화면 보기") { dismiss() }.buttonStyle(.bordered)
                        } else if settingUp != nil {
                            ProgressView("말하기 준비 중…").tint(orange)
                        } else if let score {
                            Text("\(score) / 10점").font(.title.bold().monospacedDigit())
                            Text(verbatim: turn.prompt.definition).multilineTextAlignment(.center)
                            Text(score >= WidgetReviewData.passingVoiceScore ? "뜻을 기억했어요" : "다시 복습해요")
                                .foregroundStyle(.secondary)
                            Button("다음 카드") { nextCard() }.buttonStyle(.borderedProminent).tint(orange)
                        } else if consent && homeRecordingSupported {
                            Button("홈 화면 말하기 설정") { configure() }.buttonStyle(.borderedProminent).tint(orange)
                            if !WidgetSpeechCapture.hasPermissions || !liveActivitiesEnabled {
                                Button("설정 열기") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
                            }
                        } else if consent {
                            microphone
                            if !capture.transcript.isEmpty {
                                Text(verbatim: capture.transcript).multilineTextAlignment(.center)
                            }
                            if let error = capture.errorMessage { Text(error).foregroundStyle(.secondary) }
                            if capture.needsSettings {
                                Button("설정 열기") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
                            }
                        } else {
                            Image(systemName: "mic.fill").font(.largeTitle).foregroundStyle(orange)
                            Text("말한 뜻은 iPhone에서 글로 바꿔요. 문제와 정답, 인식된 답변 텍스트를 Google Gemini에 보내 10점 만점으로 채점해요.")
                                .multilineTextAlignment(.center)
                            Button(homeRecordingSupported ? "동의하고 설정하기" : "동의하고 말하기") {
                                guard let ownerID, isCurrent(turn) else { return }
                                WidgetVoiceConsent.grant(for: ownerID)
                                consent = true
                                configure()
                            }.buttonStyle(.borderedProminent).tint(orange)
                        }
                    }
                    if let message { Text(message).foregroundStyle(.secondary).multilineTextAlignment(.center) }
                }
                .padding(.vertical, 32).frame(maxWidth: 460).frame(maxWidth: .infinity)
            }
        }
        .padding(20)
        .onAppear(perform: openCard)
        .onDisappear(perform: stopSession)
        .onReceive(NotificationCenter.default.publisher(for: .widgetVoiceConsentRevoked)) { note in
            guard let ownerID, note.object as? String == ownerID else { return }
            stopSession()
            consent = false
            homeReady = false
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            stopSession()
        }
    }

    private var voiceState: VoiceCaptureStatus.State {
        if gradeTask != nil { return .grading }
        switch capture.phase {
        case .idle: return capture.errorMessage == nil && message == nil ? .idle : .failed
        case .preparing: return .preparing
        case .listening: return capture.speechDetected ? .speaking : .listening
        case .finishing: return .finishing
        case .readyToSend: return .readyToSend
        case .sending: return .sending
        }
    }

    private var homeRecordingSupported: Bool {
        if #available(iOS 18.0, *) { return true }
        return false
    }

    private var liveActivitiesEnabled: Bool {
        if #available(iOS 18.0, *) { return ActivityAuthorizationInfo().areActivitiesEnabled }
        return true
    }

    private var microphone: some View {
        let state = voiceState
        let canRetryGrade = state == .failed && !spoken.isEmpty && message != nil
        return VStack(spacing: 8) {
            if state.canSend {
                Text(verbatim: state.statusLabel).font(.subheadline).foregroundStyle(.secondary)
            }
            if capture.phase == .listening {
                HStack(spacing: 3) {
                    ForEach(capture.levels.indices, id: \.self) { i in
                        Capsule().fill(orange)
                            .frame(width: 4, height: max(2, 26 * capture.levels[i]))
                    }
                }
                .frame(height: 26).accessibilityHidden(true)
                .animation(reduceMotion ? nil : .linear(duration: 0.075), value: capture.levels)
            }
            if state.isSubmitting {
                VoiceSendPlane(inApp: true)
                    .font(.title3.weight(.semibold)).frame(width: 28, height: 28)
                    .foregroundStyle(orange)
                    .frame(minWidth: 146, minHeight: 44)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: state.statusLabel))
            } else {
                Button {
                    if state.canSend { capture.send() }
                    else if canRetryGrade { grade(spoken) }
                    else { configure() }
                } label: {
                    Label(canRetryGrade ? "다시 보내기" : state.buttonLabel,
                          systemImage: state.canSend ? "paperplane.fill" : state.symbol)
                        .font(.headline).frame(minWidth: 146, minHeight: 44)
                }
                .buttonStyle(.borderedProminent).tint(orange)
                .disabled(state.isActive && !state.canSend)
            }
        }
    }

    private func openCard() {
        guard !opened else { return }
        opened = true
        let data = ReviewDeckStore.load()
        guard let current = data.turn, current.phase == .recall, current.reviewId == requestedID,
              current.token == requestedToken, let id = data.deck?.ownerId else {
            message = "카드가 바뀌었어요. 위젯에서 현재 단어의 마이크를 눌러 주세요."
            return
        }
        ownerID = id
        turn = current
        consent = WidgetVoiceConsent.isGranted(for: id)
        if consent { configure() }
    }

    private func configure() {
        guard let ownerID, consent, WidgetVoiceConsent.isGranted(for: ownerID), let turn, isCurrent(turn), settingUp == nil else { return }
        message = nil
        settingUp = Task { @MainActor in
            defer { settingUp = nil }
            guard await WidgetSpeechCapture.requestPermissions() else {
                if !Task.isCancelled { message = "설정에서 마이크와 음성 인식을 허용해 주세요." }
                return
            }
            guard !Task.isCancelled else { return }
            guard WidgetSpeechCapture.koreanRecognizer != nil else {
                message = WidgetSpeechCapture.recognitionUnavailable
                return
            }
            if homeRecordingSupported && !liveActivitiesEnabled {
                message = "홈 화면에서 녹음하려면 iPhone 설정에서 Orange Dust의 실시간 현황을 켜 주세요."
                return
            }
            guard WidgetVoiceConsent.isGranted(for: ownerID), isCurrent(turn) else { return }
            VoiceCaptureStatus.enabledOwner = ownerID
            do {
                try await WidgetVoiceGrader.shared.prepare(ownerID: ownerID)
                try Task.checkCancellation()
                guard WidgetVoiceConsent.isGranted(for: ownerID), VoiceCaptureStatus.enabledOwner == ownerID, isCurrent(turn) else { return }
                if homeRecordingSupported {
                    VoiceCaptureStatus.readyOwner = ownerID
                    if VoiceCaptureStatus.current(for: turn) == .needsSetup {
                        VoiceCaptureStatus.set(.idle, turn: turn)
                    }
                    homeReady = true
                    onHomeSetupReady()
                    WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
                } else { begin() }
            } catch {
                if !Task.isCancelled { message = error.localizedDescription }
            }
        }
    }

    private func isCurrent(_ turn: WidgetTurn) -> Bool {
        let data = ReviewDeckStore.load()
        return data.deck?.signedIn == true && data.deck?.ownerId == ownerID && data.turn?.phase == .recall
            && data.turn?.reviewId == turn.reviewId && data.turn?.token == turn.token
    }

    private func begin() {
        guard let turn, let ownerID, consent, WidgetVoiceConsent.isGranted(for: ownerID), isCurrent(turn) else {
            message = "카드가 바뀌었어요. 위젯에서 현재 단어를 확인해 주세요."
            return
        }
        message = nil
        spoken = ""
        capture.start { text in grade(text) }
    }

    private func grade(_ text: String) {
        guard let turn, let ownerID, consent, score == nil, gradeTask == nil, isCurrent(turn) else { return }
        spoken = text
        message = nil
        gradeTask = Task { @MainActor in
            defer { gradeTask = nil }
            do {
                let value = try await WidgetVoiceGrader.shared.grade(turn: turn, ownerID: ownerID, transcript: text)
                try Task.checkCancellation()
                var saved: String?
                try ReviewDeckStore.update { data in
                    if data.deck?.ownerId == ownerID,
                       data.applyVoiceScore(value, reviewId: turn.reviewId, token: turn.token) {
                        saved = data.turn?.token
                    }
                }
                guard let saved else {
                    message = "카드가 바뀌어 채점 결과를 적용하지 않았어요."
                    return
                }
                score = value
                resultToken = saved
                WidgetCenter.shared.reloadAllTimelines()
            } catch {
                if !Task.isCancelled { message = error.localizedDescription }
            }
        }
    }

    private func nextCard() {
        guard let turn, let resultToken else { return }
        do {
            try ReviewDeckStore.update { data in
                if data.deck?.ownerId == ownerID {
                    data.apply(.next, reviewId: turn.reviewId, token: resultToken)
                }
            }
            WidgetCenter.shared.reloadAllTimelines()
            dismiss()
        } catch { message = "카드를 넘기지 못했어요. 다시 시도해 주세요." }
    }

    private func stopSession() {
        capture.cancel()
        settingUp?.cancel()
        gradeTask?.cancel()
    }
}
