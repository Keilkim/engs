import AppIntents
import WidgetKit

/// "뜻 보기": shows the definition of the card on screen. Nothing is graded yet.
struct RevealDefinitionIntent: AppIntent {
    static let title: LocalizedStringResource = "뜻 보기"
    static let isDiscoverable = false

    @Parameter(title: "복습 ID")
    var reviewId: String

    init() {}

    init(reviewId: String) {
        self.reviewId = reviewId
    }

    func perform() async throws -> some IntentResult {
        ReviewDeckStore.revealedReviewId = reviewId
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

/// "몰라요" / "기억나요": queues the answer for the app to record, then moves to the next card.
struct AnswerReviewIntent: AppIntent {
    static let title: LocalizedStringResource = "복습 답하기"
    static let isDiscoverable = false

    @Parameter(title: "복습 ID")
    var reviewId: String

    @Parameter(title: "기억함")
    var correct: Bool

    init() {}

    init(reviewId: String, correct: Bool) {
        self.reviewId = reviewId
        self.correct = correct
    }

    func perform() async throws -> some IntentResult {
        ReviewDeckStore.appendAnswer(reviewId: reviewId, correct: correct)
        ReviewDeckStore.revealedReviewId = nil
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}
