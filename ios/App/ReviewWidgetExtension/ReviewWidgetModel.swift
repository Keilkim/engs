import Foundation
import WidgetKit

/// What the widget shows right now, derived from the shared deck and the answers given on the widget.
struct ReviewSnapshot {
    enum State {
        /// The app has never handed over a deck.
        case noDeck
        /// The app was signed out: no account, so nothing to review here.
        case signedOut
        /// The deck's cards are answered but more are due today: the rest is in the app.
        case moreInApp
        /// Nothing due is left today.
        case finished
        case card(ReviewCard, revealed: Bool)
    }

    var state: State
    var done: Int
    var target: Int
    /// Today's due cards not answered on the widget yet (the badge's number, less the widget's answers).
    var remaining: Int
    var nextWord: String?

    static let sample = ReviewSnapshot(
        state: .card(ReviewCard(reviewId: "sample", annotationId: "", word: "went", lemma: "go",
                                definition: "가다 (go의 과거형)", kind: "word"), revealed: false),
        done: 3, target: 5, remaining: 2, nextWord: "went"
    )

    static func load(now: Date = Date(), calendar: Calendar = .current) -> ReviewSnapshot {
        guard let deck = ReviewDeckStore.loadDeck() else {
            return ReviewSnapshot(state: .noDeck, done: 0, target: 0, remaining: 0, nextWord: nil)
        }
        guard deck.signedIn else {
            return ReviewSnapshot(state: .signedOut, done: 0, target: 0, remaining: 0, nextWord: nil)
        }
        let answers = ReviewDeckStore.loadPendingAnswers()
        let answeredIds = Set(answers.map(\.reviewId))
        let deckIds = Set(deck.cards.map(\.reviewId))

        // The deck's progress was true when the app wrote it. Answers given on the widget since then
        // (for cards in this deck) add to it. A deck written on an earlier day starts again from 0.
        let deckIsFromToday = ReviewDeckStore.deckWrittenAt.map { calendar.isDate($0, inSameDayAs: now) } ?? false
        let widgetDone = answers.filter { answer in
            guard deckIds.contains(answer.reviewId) else { return false }
            if deckIsFromToday { return true }
            guard let at = ReviewDeckStore.parseISO(answer.at) else { return false }
            return calendar.isDate(at, inSameDayAs: now)
        }.count
        let done = (deckIsFromToday ? deck.progress.done : 0) + widgetDone

        let unanswered = deck.cards.filter { !answeredIds.contains($0.reviewId) }
        let target = max(deck.progress.target, 0)
        // Every due card counts, not only the deck's: dueCount less the deck cards answered here.
        let answeredInDeck = deck.cards.count - unanswered.count
        let remaining = max((deck.dueCount ?? deck.cards.count) - answeredInDeck, unanswered.count)
        guard let current = unanswered.first else {
            let state: State = remaining > 0 ? .moreInApp : .finished
            return ReviewSnapshot(state: state, done: done, target: target, remaining: remaining, nextWord: nil)
        }
        let revealed = ReviewDeckStore.revealedReviewId == current.reviewId
        return ReviewSnapshot(state: .card(current, revealed: revealed), done: done, target: target,
                              remaining: remaining, nextWord: current.word)
    }
}

struct ReviewEntry: TimelineEntry {
    let date: Date
    let snapshot: ReviewSnapshot
}

struct ReviewProvider: TimelineProvider {
    func placeholder(in context: Context) -> ReviewEntry {
        ReviewEntry(date: Date(), snapshot: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (ReviewEntry) -> Void) {
        let snapshot = ReviewSnapshot.load()
        // The widget gallery shows an example card until the app has handed over a deck.
        if context.isPreview, case .noDeck = snapshot.state {
            completion(ReviewEntry(date: Date(), snapshot: .sample))
        } else {
            completion(ReviewEntry(date: Date(), snapshot: snapshot))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ReviewEntry>) -> Void) {
        let now = Date()
        let entry = ReviewEntry(date: now, snapshot: ReviewSnapshot.load(now: now))
        // Redraw just after midnight so yesterday's progress does not linger.
        let calendar = Calendar.current
        let nextDay = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now.addingTimeInterval(3600)
        completion(Timeline(entries: [entry], policy: .after(nextDay.addingTimeInterval(60))))
    }
}

enum ReviewLinks {
    /// Opens the app's review screen. The web app routes it from the @capacitor/app `appUrlOpen` event.
    static let review = URL(string: "orangedust://review")!
}
