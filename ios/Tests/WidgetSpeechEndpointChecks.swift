import Foundation

@main
struct WidgetSpeechEndpointChecks {
    static func main() {
        var detector = WidgetSpeechEndpoint()
        var now = 0.0
        func feed(_ decibels: Float, frames: Int) {
            for _ in 0..<frames {
                now += 0.02
                detector.observe(decibels: decibels, duration: 0.02, now: now)
            }
        }
        func finished(_ lastTranscript: Double? = nil) -> Bool {
            detector.shouldFinish(now: now, startedAt: 0, lastTranscript: lastTranscript)
        }

        // A quiet one-syllable answer may have no partial transcript. Give the recognizer a final flush.
        feed(-66, frames: 20)
        feed(-52, frames: 7)
        feed(-66, frames: 65)
        precondition(!finished())
        feed(-66, frames: 30)
        precondition(finished())

        // A pause between two parts of an answer must not finalize the first part.
        detector = WidgetSpeechEndpoint()
        now = 0
        feed(-43, frames: 25) // steady background noise
        feed(-25, frames: 15)
        let firstPartial = now
        feed(-43, frames: 45)
        precondition(!finished(firstPartial))
        feed(-26, frames: 10)
        feed(-43, frames: 40)
        precondition(!finished(firstPartial))
        feed(-43, frames: 24)
        precondition(finished(firstPartial))

        // Room noise and a single transient must leave the initial listening window open.
        detector = WidgetSpeechEndpoint()
        now = 0
        feed(-40, frames: 40)
        feed(-17, frames: 1)
        feed(-40, frames: 310)
        precondition(!finished())
        feed(-40, frames: 50)
        precondition(finished())
        precondition(detector.shouldFinish(now: 25, startedAt: 0, lastTranscript: 24.9))
    }
}
