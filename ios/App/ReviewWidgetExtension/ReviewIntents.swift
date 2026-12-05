import AppIntents
import WidgetKit

struct RefreshVoiceStatusIntent: AppIntent {
    static let title: LocalizedStringResource = "말하기 상태 확인"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        WidgetCenter.shared.reloadTimelines(ofKind: "ReviewCardWidget")
        return .result()
    }
}

struct ReviewActionIntent: AppIntent {
    static let title: LocalizedStringResource = "복습 답하기"
    static let isDiscoverable = false

    @Parameter(title: "복습 ID") var reviewId: String
    @Parameter(title: "카드 차례") var token: String
    @Parameter(title: "답변") var action: String
    @Parameter(title: "읽을 쪽") var page: Int?

    init() {}

    init(_ turn: WidgetTurn, _ action: ReviewAction, page: Int? = nil) {
        self.reviewId = turn.reviewId
        self.token = turn.token
        self.action = action.rawValue
        self.page = page
    }

    func perform() async throws -> some IntentResult {
        if let action = ReviewAction(rawValue: action) {
            var ownerWithInteraction: String?
            try ReviewDeckStore.update { data in
                guard let turn = data.turn, turn.reviewId == reviewId, turn.token == token else { return }
                if turn.phase == .recall, VoiceCaptureStatus.current(for: turn).isActive { return }
                data.apply(action, reviewId: reviewId, token: token, page: page)
                if data.practice.token != token { ownerWithInteraction = data.deck?.ownerId }
            }
            if let ownerWithInteraction { VoiceCaptureStatus.noteStudyAction(owner: ownerWithInteraction) }
            WidgetCenter.shared.reloadAllTimelines()
        }
        return .result()
    }
}
