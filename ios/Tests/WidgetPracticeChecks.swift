import Foundation

// Receives decks produced by the real JS builder (src/native/native.test.mjs).
@main
struct WidgetPracticeChecks {
    static func main() throws {
        let decks = try JSONDecoder().decode([ReviewDeck].self, from: FileHandle.standardInput.readDataToEndOfFile())
        var data = WidgetReviewData()
        func tap(_ action: ReviewAction) {
            let turn = data.turn!
            data.apply(action, reviewId: turn.reviewId, token: turn.token)
        }

        data.replaceDeck(decks[0]) // A sentence with two expressions and one extra practice word.
        let first = data.turn!
        precondition(first.phase == .recall && first.scheduled && first.prompt.word == "used to")
        tap(.forgot)
        precondition(data.turn!.phase == .study && data.turn!.prompt.definition == "예전에 하곤 했다")
        let answerPage = data.turn!
        data.apply(.readPage, reviewId: answerPage.reviewId, token: answerPage.token, page: 1)
        precondition(data.turn!.phase == .study && data.turn!.readingPage == 1 && data.answers.isEmpty)
        data.apply(.next, reviewId: answerPage.reviewId, token: answerPage.token)
        precondition(data.turn!.readingPage == 1 && data.turn!.phase == .study)
        data.apply(.remember, reviewId: first.reviewId, token: first.token)
        precondition(data.turn!.phase == .study && data.answers.isEmpty)
        tap(.next)
        precondition(data.turn!.phase == .recall && data.turn!.prompt.word == "every day" && data.turn!.readingPage == 0)
        tap(.remember)
        precondition(data.turn!.phase == .choice && data.turn!.options.contains("매일"))
        let choices = data.turn!
        data.apply(.readPage, reviewId: choices.reviewId, token: choices.token, page: 2)
        data.replaceDeck(decks[0])
        precondition(data.turn!.readingPage == 2 && data.turn!.options == choices.options && data.answers.isEmpty)
        tap(data.turn!.correctFirst ? .first : .second)
        precondition(data.pending(for: "learner").map(\.correct) == [false])
        precondition(data.turn!.prompt.word == "postpone" && !data.turn!.scheduled)
        tap(.remember)
        tap(data.turn!.correctFirst ? .second : .first)
        precondition(data.turn!.phase == .study && data.turn!.prompt.definition == "미루다")
        tap(.next)
        precondition(data.turn!.prompt.word == "used to" && !data.turn!.scheduled)
        precondition(data.answers.count == 1)

        data.replaceDeck(decks[1]) // One saved word, no other meaning for a comparison.
        for _ in 0..<5 {
            let before = data.turn!
            precondition(!before.scheduled && before.phase == .recall)
            tap(.remember)
            precondition(data.turn!.phase == .compare)
            tap(.matched)
            data.apply(.forgot, reviewId: before.reviewId, token: before.token)
            precondition(data.turn!.reviewId == before.reviewId && data.turn!.phase == .recall)
        }
        precondition(data.answers.count == 1)
        data = try JSONDecoder().decode(WidgetReviewData.self, from: JSONEncoder().encode(data))
        precondition(data.turn!.phase == .recall)
        data.replaceDeck(decks[2])
        precondition(data.turn == nil && data.pending(for: "other").isEmpty)
        data.replaceDeck(decks[3])
        precondition(data.turn!.sample && !data.turn!.scheduled)
        var sampled: [String] = []
        for _ in 0..<4 {
            sampled.append(data.turn!.prompt.word)
            tap(.forgot)
            tap(.next)
        }
        precondition(sampled == ["postpone", "figure out", "reservation", "postpone"])
        precondition(data.answers.count == 1)

        data.replaceDeck(decks[4]) // Previous app format without owner, parts or extra practice.
        precondition(data.turn!.scheduled && !data.turn!.sample)
        tap(.remember)
        tap(.matched)
        precondition(!data.turn!.scheduled)
    }
}
