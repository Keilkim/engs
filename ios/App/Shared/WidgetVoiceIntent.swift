import AppIntents
import Foundation

/// The intent runs in the foreground app. A cold launch can deliver it before the scene is active.
@MainActor
enum WidgetVoiceLaunch {
    private static var pending: (String, String)?
    static var present: ((String, String) -> Void)? {
        didSet {
            if let present, let (id, token) = pending {
                pending = nil
                present(id, token)
            }
        }
    }

    static func receive(id: String, token: String) {
        if let present { present(id, token) }
        else { pending = (id, token) }
    }
}

@available(iOS 17.0, *)
struct WidgetVoiceIntent: AppIntent {
    static let title: LocalizedStringResource = "위젯에서 뜻 말하기"
    static let isDiscoverable = false
    static let openAppWhenRun = true
    @Parameter(title: "복습 ID") var reviewId: String
    @Parameter(title: "카드 차례") var token: String

    init() {}
    init(_ turn: WidgetTurn) {
        reviewId = turn.reviewId
        token = turn.token
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        WidgetVoiceLaunch.receive(id: reviewId, token: token)
        return .result()
    }
}
