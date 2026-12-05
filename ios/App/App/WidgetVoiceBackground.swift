import ActivityKit
import Combine
import UIKit
import WidgetKit

/// Owns the one user-initiated recording. The widget renders snapshots; it never opens the audio input itself.
@available(iOS 18.0, *)
@MainActor
final class WidgetVoiceBackground {
    static let shared = WidgetVoiceBackground()
    private let capture = WidgetSpeechCapture()
    private var current: WidgetTurn?
    private var ownerID: String?
    private var activity: Activity<WidgetVoiceAttributes>?
    private var observation: AnyCancellable?
    private var activityWatcher: Task<Void, Never>?
    private var grading: Task<Void, Never>?
    private var executionTime = UIBackgroundTaskIdentifier.invalid
    private var revocation: AnyCancellable?

    private init() {
        revocation = NotificationCenter.default.publisher(for: .widgetVoiceConsentRevoked)
            .sink { [weak self] note in
                guard let owner = note.object as? String else { return }
                Task { @MainActor in
                    guard let self, self.ownerID == owner, let turn = self.current else { return }
                    self.publish(.idle, turn)
                    await self.finish()
                }
            }
    }

    func toggle(id: String, token: String, stopOnly: Bool) async {
        if let current {
            if current.reviewId == id, current.token == token {
                if stopOnly, capture.phase == .listening { capture.stop() }
                return
            }
            guard !stopOnly, let next = ReviewDeckStore.load().turn, next.phase == .recall,
                  next.reviewId == id, next.token == token else { return }
            await finish()
        }
        let data = ReviewDeckStore.load()
        guard !stopOnly, let turn = data.turn, turn.phase == .recall, turn.reviewId == id, turn.token == token,
              let owner = data.deck?.ownerId else { return }
        guard WidgetVoiceConsent.isGranted(for: owner), VoiceCaptureStatus.enabledOwner == owner,
              WidgetSpeechCapture.hasPermissions, WidgetVoiceGrader.shared.hasCredential(for: owner) else {
            VoiceCaptureStatus.readyOwner = nil
            publish(.failed, turn, "마이크를 눌러 말하기 설정을 확인해 주세요.")
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            VoiceCaptureStatus.readyOwner = nil
            publish(.failed, turn, "실시간 현황을 허용한 뒤 마이크를 눌러 주세요.")
            return
        }
        current = turn
        ownerID = owner
        publish(.preparing, turn)
        do {
            // Clean up a system activity left by an interrupted process before starting another one.
            for old in Activity<WidgetVoiceAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
            guard current?.token == token else { return }
            guard WidgetVoiceGrader.shared.hasCredential(for: owner) else {
                publish(.failed, turn, "앱에서 말하기 설정을 다시 확인해 주세요.")
                await finish()
                return
            }
            let live = try Activity.request(
                attributes: WidgetVoiceAttributes(word: turn.prompt.word, reviewID: id, token: token),
                content: ActivityContent(state: .init(status: "마이크 준비 중"), staleDate: Date().addingTimeInterval(40)),
                pushType: nil
            )
            activity = live
            activityWatcher = Task { [weak self] in
                for await state in live.activityStateUpdates {
                    guard !Task.isCancelled, let self, self.activity?.id == live.id else { return }
                    if state == .dismissed || state == .ended {
                        if self.grading == nil {
                            self.publish(.failed, turn, "녹음을 마쳤어요. 다시 말할 수 있어요.")
                            await self.finish()
                        }
                        return
                    }
                }
            }
            observation = capture.$phase.dropFirst().sink { [weak self] phase in
                Task { @MainActor in
                    guard let self, self.activity?.id == live.id, self.capture.phase == phase else { return }
                    switch phase {
                    case .listening:
                        self.publish(.listening, turn)
                        await live.update(ActivityContent(state: .init(status: "듣고 있어요"), staleDate: Date().addingTimeInterval(35)))
                    case .finishing:
                        self.holdExecutionTime(turn)
                    case .idle:
                        if let error = self.capture.errorMessage {
                            self.publish(.failed, turn, error)
                            await self.finish()
                        }
                    case .preparing: break
                    }
                }
            }
            capture.start(allowBackground: true) { [weak self] spoken in
                guard let self, self.current?.token == token else { return }
                self.holdExecutionTime(turn)
                self.publish(.grading, turn)
                self.grading = Task { @MainActor in
                    await self.endActivity()
                    do {
                        let score = try await WidgetVoiceGrader.shared.grade(turn: turn, ownerID: owner, transcript: spoken)
                        try Task.checkCancellation()
                        var saved = false
                        try ReviewDeckStore.update { data in
                            if data.deck?.ownerId == owner {
                                saved = data.applyVoiceScore(score, reviewId: id, token: token)
                            }
                        }
                        if saved { self.publish(.idle, turn) }
                        else { self.publish(.failed, turn, "카드가 바뀌었어요. 다시 확인해 주세요.") }
                    } catch {
                        guard self.current?.token == token, !Task.isCancelled else { return }
                        self.publish(.failed, turn, error.localizedDescription)
                    }
                    if self.current?.token == token { await self.finish() }
                }
            }
            if capture.phase == .idle, let error = capture.errorMessage {
                // Release this attempt before the intent returns so the next tap can start a new recording.
                publish(.failed, turn, error)
                await finish()
                return
            }
            // Keep the intent alive until the input is attached (or permission/recognition fails).
            while current?.token == token && capture.phase == .preparing {
                try await Task.sleep(nanoseconds: 50_000_000)
            }
        } catch {
            if current?.token == token {
                publish(.failed, turn, "홈 화면에서 녹음을 시작하지 못했어요. 실시간 현황 설정을 확인해 주세요.")
                await finish()
            }
        }
    }

    private func publish(_ state: VoiceCaptureStatus.State, _ turn: WidgetTurn, _ message: String? = nil) {
        VoiceCaptureStatus.set(state, turn: turn, message: message)
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
    }

    private func holdExecutionTime(_ turn: WidgetTurn) {
        guard executionTime == .invalid else { return }
        executionTime = UIApplication.shared.beginBackgroundTask(withName: "Finish spoken widget answer") { [weak self] in
            Task { @MainActor in
                guard let self, self.current?.token == turn.token else { return }
                self.publish(.failed, turn, "채점 시간이 끝났어요. 다시 말해 주세요.")
                await self.finish()
            }
        }
    }

    private func endActivity() async {
        activityWatcher?.cancel()
        activityWatcher = nil
        let ending = activity
        activity = nil
        await ending?.end(nil, dismissalPolicy: .immediate)
    }

    private func finish() async {
        current = nil
        ownerID = nil
        observation?.cancel()
        observation = nil
        capture.cancel()
        grading?.cancel()
        grading = nil
        let hold = executionTime
        executionTime = .invalid
        await endActivity()
        if hold != .invalid { UIApplication.shared.endBackgroundTask(hold) }
    }
}
