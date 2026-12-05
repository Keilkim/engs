import Foundation
import Security

@MainActor
final class WidgetVoiceGrader {
    static let shared = WidgetVoiceGrader()
    static let unavailableMessage = "이 iPhone에서 Apple Intelligence의 한국어 채점을 사용할 수 없어요. 위젯의 카드보기로 복습할 수 있어요."

    private struct GradeJob {
        let id: UUID
        let owner: String
        let turn: WidgetTurn
        let task: Task<Int, Error>
    }

    private struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private var activeGrade: GradeJob?

    // Releases before on-device-only grading saved one short-lived token in the app's Keychain.
    static func clearLegacySession() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.orangedust.engs.widget-voice",
            kSecAttrAccount as String: "grading-session"
        ]
        SecItemDelete(query as CFDictionary)
        UserDefaults(suiteName: ReviewDeckStore.appGroup)?.removeObject(forKey: "widgetVoice.expiry")
    }

    func revokeConsent(for owner: String) {
        if VoiceCaptureStatus.enabledOwner == owner { VoiceCaptureStatus.enabledOwner = nil }
        if VoiceCaptureStatus.readyOwner == owner { VoiceCaptureStatus.readyOwner = nil }
        if activeGrade?.owner == owner {
            activeGrade?.task.cancel()
            activeGrade = nil
        }
    }

    // Called after deck/account changes, including sign-out during grading.
    func validatePending() {
        let data = ReviewDeckStore.load()
        if let owner = VoiceCaptureStatus.enabledOwner, data.deck?.signedIn != true || data.deck?.ownerId != owner {
            revokeConsent(for: owner)
        }
        if let job = activeGrade, !isCurrent(job.turn, owner: job.owner) {
            job.task.cancel()
            activeGrade = nil
        }
    }

    func grade(turn: WidgetTurn, ownerID: String, transcript: String) async throws -> Int {
        try Task.checkCancellation()
        guard isCurrent(turn, owner: ownerID) else { throw accountChanged }
        guard LocalWidgetVoiceGrade.isAvailable else { throw Failure(message: Self.unavailableMessage) }
        let answer = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty else { throw Failure(message: "말소리를 듣지 못했어요. 다시 말해 주세요.") }

        activeGrade?.task.cancel()
        let id = UUID()
        let scoring = Task { try await LocalWidgetVoiceGrade.score(turn: turn, transcript: answer) }
        activeGrade = GradeJob(id: id, owner: ownerID, turn: turn, task: scoring)
        defer { if activeGrade?.id == id { activeGrade = nil } }
        let score: Int
        do {
            score = try await withTaskCancellationHandler(operation: { try await scoring.value }, onCancel: { scoring.cancel() })
        } catch {
            try Task.checkCancellation()
            guard isCurrent(turn, owner: ownerID) else { throw accountChanged }
            if error is CancellationError { throw error }
            throw Failure(message: LocalWidgetVoiceGrade.isAvailable
                ? "이 iPhone에서 채점을 마치지 못했어요. 다시 시도하거나 카드보기로 복습해 주세요."
                : Self.unavailableMessage)
        }
        try Task.checkCancellation()
        guard activeGrade?.id == id, isCurrent(turn, owner: ownerID) else { throw accountChanged }
        return score
    }

    private var accountChanged: Failure { Failure(message: "계정이나 카드가 바뀌었어요. 위젯에서 다시 시작해 주세요.") }

    private func isCurrent(_ turn: WidgetTurn, owner: String) -> Bool {
        let data = ReviewDeckStore.load()
        guard data.deck?.signedIn == true, data.deck?.ownerId == owner, VoiceCaptureStatus.enabledOwner == owner,
              let current = data.turn else { return false }
        return current.phase == .recall && current.reviewId == turn.reviewId && current.token == turn.token &&
            current.prompt.word == turn.prompt.word && current.prompt.definition == turn.prompt.definition
    }
}
