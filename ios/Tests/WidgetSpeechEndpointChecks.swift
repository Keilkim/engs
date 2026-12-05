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
        precondition(detector.hasVoice)
        feed(-66, frames: 65)
        precondition(!finished())
        feed(-66, frames: 115)
        precondition(finished())

        // A pause between two parts of an answer must not finalize the first part.
        detector = WidgetSpeechEndpoint()
        now = 0
        feed(-43, frames: 25) // steady background noise
        feed(-25, frames: 15)
        let firstPartial = now
        feed(-43, frames: 115)
        precondition(!finished(firstPartial))
        feed(-26, frames: 10)
        feed(-43, frames: 40)
        precondition(!finished(firstPartial))
        feed(-43, frames: 140)
        precondition(finished(firstPartial))

        // Room noise and a single transient must leave the initial listening window open.
        detector = WidgetSpeechEndpoint()
        now = 0
        feed(-40, frames: 40)
        feed(-17, frames: 1)
        feed(-40, frames: 310)
        precondition(!detector.hasVoice)
        precondition(!finished())
        feed(-40, frames: 50)
        precondition(finished())
        precondition(detector.shouldFinish(now: 25, startedAt: 0, lastTranscript: 24.9))

        // Only a pause after a sufficiently audible answer reveals the widget's manual Send.
        detector = WidgetSpeechEndpoint()
        now = 0
        feed(-63, frames: 55)
        feed(-50, frames: 12) // quiet nearby speech
        feed(-20, frames: 1)  // short transient
        feed(-63, frames: 30)
        precondition(detector.remainingSendDelay(at: now) == nil)
        feed(-27, frames: 8)
        feed(-63, frames: 18)
        precondition(detector.remainingSendDelay(at: now)! > 0)
        feed(-29, frames: 6) // continuing the answer restarts the half second
        let endOfAnswer = now
        feed(-53, frames: 24) // faint background sound doesn't restart it
        precondition(detector.remainingSendDelay(at: endOfAnswer + 0.49)! > 0)
        precondition(detector.remainingSendDelay(at: endOfAnswer + 0.5) == 0)
        precondition(!finished()) // The button is available while the microphone still listens.

        // The same final text and Send tap may arrive in either order.
        var phase = WidgetSpeechPhase.listening
        precondition(phase.receiveFinal() == .holdFinal && phase == .readyToSend)
        precondition(phase.receiveFinal() == .none)
        precondition(phase.requestSend() == .deliverFinal && phase == .idle)
        precondition(phase.requestSend() == .none)
        precondition(phase.receiveFinal() == .none)

        phase = .listening
        precondition(phase.requestSend() == .closeInput && phase == .sending)
        precondition(phase.requestSend() == .none)
        precondition(phase.receiveFinal() == .deliverFinal && phase == .idle)
        phase = .finishing
        precondition(phase.requestSend() == .waitForFinal && phase == .sending)
        precondition(phase.receiveFinal() == .deliverFinal && phase == .idle)

        phase = .finishing
        precondition(phase.receiveFinal() == .holdFinal)
        phase = .idle // interrupted, expired, or cancelled before the user taps Send
        precondition(phase.requestSend() == .none)
    }
}
