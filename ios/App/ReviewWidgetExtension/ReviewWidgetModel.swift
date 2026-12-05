import Foundation
import WidgetKit

struct ReviewSnapshot {
    enum State {
        case noDeck, signedOut, empty
        case card(WidgetTurn)
    }

    let state: State
    var done = 0
    var target = 0
    var remaining = 0
    var voiceEnabled = false
    var voice = VoiceCaptureStatus.Presentation()

    var link: URL {
        switch state {
        case .noDeck, .signedOut, .empty: return URL(string: "orangedust://login?from=widget")!
        case .card: return URL(string: "orangedust://review")!
        }
    }

    static let sample = ReviewSnapshot(state: .card(WidgetTurn(reviewId: "sample", token: "preview",
        prompt: ReviewPrompt(word: "went", lemma: "go", definition: "가다", distractor: "기다리다"),
        phase: .recall, correctFirst: false, scheduled: true, sample: false)), done: 3, target: 5, remaining: 2)

    static func load(now: Date = Date(), calendar: Calendar = .current) -> ReviewSnapshot {
        let data = ReviewDeckStore.load()
        guard let deck = data.deck else { return ReviewSnapshot(state: .noDeck) }
        guard deck.signedIn else { return ReviewSnapshot(state: .signedOut) }
        guard let turn = data.turn else { return ReviewSnapshot(state: .empty) }

        let ids = Set(deck.cards.map(\.reviewId))
        let answers = data.pending(for: deck.ownerId).filter { ids.contains($0.reviewId) }
        let sameDay = { (date: Date) in calendar.isDate(date, inSameDayAs: now) }
        let today = ReviewDeckStore.parseISO(deck.updatedAt).map(sameDay) == true
        let widgetDone = answers.filter { ReviewDeckStore.parseISO($0.at).map(sameDay) == true }.count
        var voice = VoiceCaptureStatus.presentation(for: turn, at: now)
        if turn.phase == .recall, voice.state == .idle, let window = VoiceCaptureStatus.studyWindow,
           window.owner == deck.ownerId, window.deadline > now {
            voice = .init(state: .muted, expiresAt: window.deadline, studyWindowID: window.id)
        }
        return ReviewSnapshot(state: .card(turn), done: (today ? deck.progress.done : 0) + widgetDone,
                              target: deck.progress.target, remaining: max(0, (deck.dueCount ?? ids.count) - answers.count),
                              voiceEnabled: VoiceCaptureStatus.voiceEnabled(for: deck), voice: voice)
    }
}

struct ReviewEntry: TimelineEntry {
    let date: Date
    let snapshot: ReviewSnapshot
}

struct ReviewProvider: TimelineProvider {
    func placeholder(in context: Context) -> ReviewEntry { ReviewEntry(date: Date(), snapshot: .sample) }

    func getSnapshot(in context: Context, completion: @escaping (ReviewEntry) -> Void) {
        completion(ReviewEntry(date: Date(), snapshot: context.isPreview ? .sample : ReviewSnapshot.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ReviewEntry>) -> Void) {
        let now = Date()
        completion(Self.timeline(for: ReviewEntry(date: now, snapshot: ReviewSnapshot.load(now: now))))
    }

    static func timeline(for entry: ReviewEntry) -> Timeline<ReviewEntry> {
        let now = entry.date
        let nextDay = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: now))
        var refresh = nextDay ?? now.addingTimeInterval(3600)
        let voice = entry.snapshot.voice
        if voice.state.isSubmitting {
            // A future retry or failure baked into this timeline can cover a score
            // already saved by the app. Re-read the card at the next deadline.
            let next = [voice.retryAt, voice.expiresAt].compactMap { $0 }.filter { $0 > now }.min()
            return Timeline(entries: [entry], policy: .after(next ?? refresh))
        }
        var entries = [entry]
        if let expiration = entry.snapshot.voice.expiresAt {
            // An inactive control can expire even while the host app is suspended.
            var expired = entry.snapshot
            expired.voice = expired.voice.at(expiration)
            entries.append(ReviewEntry(date: expiration, snapshot: expired))
            if let retryEnd = expired.voice.expiresAt, retryEnd > expiration {
                expired.voice = expired.voice.at(retryEnd)
                entries.append(ReviewEntry(date: retryEnd, snapshot: expired))
            }
            refresh = min(refresh, expiration)
        }
        return Timeline(entries: entries, policy: .after(refresh))
    }
}
