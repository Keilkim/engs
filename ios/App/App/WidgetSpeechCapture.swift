import Accelerate
import AudioToolbox
import AVFoundation
import Combine
import OSLog
import Speech
import UIKit

/// Captures one spoken meaning. Only the recognized text leaves this component.
@MainActor
final class WidgetSpeechCapture: ObservableObject {
    typealias Phase = WidgetSpeechPhase

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var levels = Array(repeating: CGFloat.zero, count: 15)
    @Published private(set) var transcript = ""
    @Published private(set) var speechDetected = false
    @Published private(set) var offersWidgetSend = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var needsSettings = false

    private var locale: Locale

    init(locale: Locale = Locale(identifier: "ko-KR")) { self.locale = locale }

    private var attempt: UUID?
    private var onFinal: ((String) -> Void)?
    private var preparation: Task<Void, Never>?
    private let microphone = StudyMicrophone()
    private var nextTranscriber: Task<SpeechStream?, Never>?
    private var recording: SpeechRecording?
    // A quick Send can mute the microphone before local recognition is ready.
    private var submittedBuffers: [AVAudioPCMBuffer]?
    var hasPreparedMicrophone: Bool { microphone.runningFormat != nil }
    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var startedAt: TimeInterval = 0
    private var lastTranscriptAt: TimeInterval?
    private var draftDeadline: Date?

    static var hasPermissions: Bool {
        let mic: Bool
        if #available(iOS 17.0, *) {
            mic = AVAudioApplication.shared.recordPermission == .granted
        } else {
            mic = AVAudioSession.sharedInstance().recordPermission == .granted
        }
        return mic && SFSpeechRecognizer.authorizationStatus() == .authorized
    }

    static func requestPermissions() async -> Bool {
        guard await microphonePermission() else { return false }
        return await speechPermission() == .authorized
    }

    private static func recognizer(for locale: Locale) -> SFSpeechRecognizer? {
        guard let recognizer = SFSpeechRecognizer(locale: locale),
              recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else { return nil }
        return recognizer
    }

    static func recognitionUnavailable(for locale: Locale) -> String {
        let language = locale.identifier == "en-US" ? "영어" : "한국어"
        return "이 기기에서 \(language) 음성 인식을 사용할 수 없어요."
    }

    func start(allowBackground: Bool = false, reuseOnly: Bool = false, answerLocale: Locale? = nil,
               onFinal: @escaping (String) -> Void) {
        guard phase == .idle else { return }
        if let answerLocale, answerLocale != locale {
            nextTranscriber?.cancel()
            nextTranscriber = nil
            locale = answerLocale
        }
        let id = UUID()
        attempt = id
        self.onFinal = onFinal
        transcript = ""
        speechDetected = false
        offersWidgetSend = false
        errorMessage = nil
        needsSettings = false
        phase = .preparing
        if allowBackground {
            guard Self.hasPermissions else {
                fail("앱에서 마이크와 음성 인식을 먼저 허용해 주세요.", settings: true)
                return
            }
            preparation = Task { await beginListening(id, allowBackground: true, reuseOnly: reuseOnly) }
            return
        }

        preparation = Task { [weak self] in
            let microphoneAllowed = await Self.microphonePermission()
            guard let self, self.attempt == id else { return }
            guard microphoneAllowed else {
                self.fail("설정에서 Orange Dust의 마이크를 허용해 주세요.", settings: true)
                return
            }

            let status = await Self.speechPermission()
            guard self.attempt == id else { return }
            guard status == .authorized else {
                if status == .denied {
                    self.fail("설정에서 Orange Dust의 음성 인식을 허용해 주세요.", settings: true)
                } else {
                    self.fail("이 기기에서는 음성 인식을 사용할 수 없어요.")
                }
                return
            }
            await self.beginListening(id, allowBackground: false)
        }
    }

    func send() {
        guard !expireDraftIfNeeded() else { return }
        switch phase.requestSend() {
        case .closeInput: finishInput()
        case .deliverFinal: deliver()
        default: break
        }
    }

    @discardableResult
    func expireDraftIfNeeded() -> Bool {
        guard phase == .readyToSend, let draftDeadline, draftDeadline <= Date() else { return false }
        fail("음성을 보내는 시간이 지났어요. 다시 말해 주세요.")
        return true
    }

    private func finishInput() {
        zeroLevels()
        timer?.invalidate()
        let buffered = microphone.mute()
        if let recording { recording.input.end() }
        else { submittedBuffers = buffered }
        // A recognizer can stall after endAudio. Never grade a partial result on timeout.
        guard let id = attempt else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.attempt == id, self.phase == .finishing || self.phase == .sending else { return }
                self.fail(self.transcript.isEmpty ? "말소리를 듣지 못했어요. 다시 말해 주세요." : "음성 인식을 마치지 못했어요. 다시 말해 주세요.")
            }
        }
    }

    func cancel(keepPrepared: Bool = false) {
        if attempt != nil || phase != .idle { reset() }
        if !keepPrepared {
            microphone.close()
            nextTranscriber?.cancel()
            nextTranscriber = nil
        }
        transcript = ""
        errorMessage = nil
        needsSettings = false
    }

    static func prepareRecognition(for locale: Locale) async -> Bool {
        if #available(iOS 26, *), await OnDeviceSpeechTranscription.installedModule(for: locale) != nil { return true }
        return recognizer(for: locale) != nil
    }

    func prepareNextAnswer() {
        guard nextTranscriber == nil else { return }
        nextTranscriber = Task { [locale] in await Self.prepareTranscriber(for: locale) }
    }

    private static func prepareTranscriber(for locale: Locale) async -> SpeechStream? {
        guard #available(iOS 26, *), !Task.isCancelled,
              let module = await OnDeviceSpeechTranscription.installedModule(for: locale), !Task.isCancelled else { return nil }
        let stream = await OnDeviceSpeechTranscription.prepare(module)
        if Task.isCancelled { stream?.cancel(); return nil }
        return stream
    }

    private func beginListening(_ id: UUID, allowBackground: Bool, reuseOnly: Bool = false) async {
        timer = Timer.scheduledTimer(withTimeInterval: 12, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.attempt == id, self.recording == nil,
                      self.phase == .preparing || self.phase == .listening else { return }
                self.fail("말하기 준비가 지연됐어요. 다시 말하기를 눌러 주세요.")
            }
        }
        let format: AVAudioFormat
        do {
            do {
                format = try microphone.prepare(background: allowBackground, reuseOnly: reuseOnly)
            } catch let reason as NSError where allowBackground && !reuseOnly && reason.domain == NSOSStatusErrorDomain &&
                [AVAudioSession.ErrorCode.cannotStartPlaying, .cannotInterruptOthers, .cannotStartRecording, .unspecified].contains(where: { $0.rawValue == reason.code }) {
                // The recording intent may allow microphone capture while refusing playback or
                // an interrupting shared session. Ask AVFoundation for a recording-only session.
                guard attempt == id, !Task.isCancelled else { return }
                format = try await microphone.prepareCaptureSession()
            }
            guard attempt == id, !Task.isCancelled else { return }
            try microphone.beginAnswer()
        } catch {
            guard attempt == id else { return }
            failStarting(error)
            return
        }
        startedAt = ProcessInfo.processInfo.systemUptime
        lastTranscriptAt = nil
        observeInterruptions(id, allowBackground: allowBackground)
        phase = .listening
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.attempt == id, self.phase == .listening else { return }
                self.updateLevels(forWidget: allowBackground)
            }
        }
        prepareNextAnswer()
        let pending = nextTranscriber
        let live = await pending?.value
        guard attempt == id, !Task.isCancelled else { return }
        nextTranscriber = nil
        let recognizer = Self.recognizer(for: locale)
        guard live != nil || recognizer != nil else { fail(Self.recognitionUnavailable(for: locale)); return }
        let audio = SpeechRecording(recognizer: recognizer, stream: live)
        recording = audio
        do {
            try audio.start(format: format) { [weak self] text, final, failed in
                Task { @MainActor in
                    guard let self, self.attempt == id, self.phase == .listening || self.phase == .finishing || self.phase == .sending else { return }
                    if !text.isEmpty, self.transcript != text {
                        self.transcript = text
                        if !self.speechDetected { self.speechDetected = true }
                        self.lastTranscriptAt = ProcessInfo.processInfo.systemUptime
                    }
                    if final && !text.isEmpty && !failed {
                        switch self.phase.receiveFinal() {
                        case .deliverFinal: self.deliver()
                        case .holdFinal:
                            if allowBackground && !self.offersWidgetSend {
                                guard let delay = self.microphone.activity.endpoint.remainingSendDelay(at: ProcessInfo.processInfo.systemUptime) else {
                                    self.fail("말소리가 작았어요. 조금 더 크게 말해 주세요.")
                                    return
                                }
                                // Recognition can finalize before half a second of silence.
                                // Reveal Send at the same deadline even after input has closed.
                                Task { @MainActor [weak self] in
                                    if delay > 0 { try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
                                    guard let self, self.attempt == id, self.phase == .readyToSend else { return }
                                    self.offersWidgetSend = true
                                }
                            }
                            self.closeInput()
                            self.draftDeadline = Date().addingTimeInterval(VoiceCaptureStatus.draftLifetime)
                            self.timer = Timer.scheduledTimer(withTimeInterval: VoiceCaptureStatus.draftLifetime, repeats: false) { [weak self] _ in
                                Task { @MainActor in
                                    guard self?.attempt == id else { return }
                                    self?.expireDraftIfNeeded()
                                }
                            }
                        default: break
                        }
                    } else if failed || final {
                        self.fail("말소리를 정확히 듣지 못했어요. 다시 말해 주세요.")
                    }
                }
            }
            if let buffered = submittedBuffers {
                submittedBuffers = nil
                for buffer in buffered { audio.input.append(buffer) }
                audio.input.end()
                return // Send already armed the final-result timeout.
            }
            microphone.connect(audio.input)
        } catch {
            failStarting(error)
            return
        }
    }

    private func observeInterruptions(_ id: UUID, allowBackground: Bool) {
        let center = NotificationCenter.default
        let interrupted = center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let value = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  value == AVAudioSession.InterruptionType.began.rawValue else { return }
            Task { @MainActor in
                guard let self, self.attempt == id, self.phase != .readyToSend else { return }
                self.fail("녹음이 중단됐어요. 다시 말해 주세요.")
            }
        }
        observers = [interrupted]
        if !allowBackground {
            observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.attempt == id else { return }
                    self.cancel()
                }
            })
        }
    }

    private func failStarting(_ error: Error) {
        let reason = error as NSError
        Logger(subsystem: "app.orangedust.engs", category: "WidgetMicrophone").error("Microphone start failed: \(reason.domain, privacy: .public) \(reason.code)")
        if reason.domain == NSOSStatusErrorDomain,
           [AVAudioSession.ErrorCode.cannotInterruptOthers, .insufficientPriority].contains(where: { $0.rawValue == reason.code }) {
            fail("지금은 마이크를 사용할 수 없어요. 통화나 다른 녹음을 마친 뒤 다시 눌러 주세요.")
        } else {
            fail("마이크를 연결하지 못했어요. 다시 말하기를 눌러 주세요.")
        }
    }

    private func updateLevels(forWidget: Bool) {
        let sample = microphone.activity
        levels = Array(levels.dropFirst()) + [sample.level]
        if sample.endpoint.hasVoice && !speechDetected { speechDetected = true }
        let now = ProcessInfo.processInfo.systemUptime
        if forWidget && !offersWidgetSend && sample.endpoint.remainingSendDelay(at: now) == 0 {
            offersWidgetSend = true
        }
        if recording == nil && now - startedAt >= 12 {
            fail("음성 인식 준비가 지연됐어요. 다시 말해 주세요.")
            return
        }
        if sample.endpoint.shouldFinish(now: now, startedAt: startedAt, lastTranscript: lastTranscriptAt) {
            phase = .finishing
            finishInput()
        }
    }

    private func zeroLevels() {
        levels = Array(repeating: 0, count: levels.count)
    }

    private func closeInput() {
        microphone.mute()
        submittedBuffers = nil
        timer?.invalidate()
        timer = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        recording?.close()
        recording = nil
        zeroLevels()
    }

    private func deliver() {
        let finished = onFinal
        let text = transcript
        reset()
        finished?(text)
    }

    private func reset() {
        attempt = nil
        preparation?.cancel()
        preparation = nil
        onFinal = nil
        draftDeadline = nil
        closeInput()
        speechDetected = false
        offersWidgetSend = false
        phase = .idle
    }

    private func fail(_ message: String, settings: Bool = false) {
        cancel()
        transcript = ""
        errorMessage = message
        needsSettings = settings
    }

    private static func microphonePermission() async -> Bool {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return true
            case .denied: return false
            default: return await AVAudioApplication.requestRecordPermission()
            }
        } else {
            let session = AVAudioSession.sharedInstance()
            switch session.recordPermission {
            case .granted: return true
            case .denied: return false
            default:
                return await withCheckedContinuation { continuation in
                    session.requestRecordPermission { continuation.resume(returning: $0) }
                }
            }
        }
    }

    private static func speechPermission() async -> SFSpeechRecognizerAuthorizationStatus {
        let status = SFSpeechRecognizer.authorizationStatus()
        guard status == .notDetermined else { return status }
        return await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }

    deinit {
        timer?.invalidate()
        observers.forEach(NotificationCenter.default.removeObserver)
        recording?.close()
    }
}

/// The microphone callback and main thread share the recognition request.
private final class SpeechInput {
    let request = SFSpeechAudioBufferRecognitionRequest()
    var stream: SpeechStream?

    init(stream: SpeechStream?) { self.stream = stream }
    private let lock = NSLock()
    private var ended = false
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard !ended else { return }
        if let stream { stream.append(buffer) } else { request.append(buffer) }
    }

    func end() {
        lock.lock()
        defer { lock.unlock() }
        guard !ended else { return }
        ended = true
        if let stream { stream.finishInput() } else { request.endAudio() }
    }
}

/// The input queue survives card changes. Only the current answer can receive samples.
private final class MicrophoneReceiver {
    private let lock = NSLock()
    private var input: SpeechInput?
    private var openedAt: UInt64?
    private var unstampedBuffersToSkip = 0
    private var pending: [AVAudioPCMBuffer] = []
    private var pendingFrames = 0

    private var level: CGFloat = 0
    private var endpoint = WidgetSpeechEndpoint()

    var activity: (level: CGFloat, endpoint: WidgetSpeechEndpoint) {
        lock.lock()
        defer { lock.unlock() }
        return (level, endpoint)
    }

    func beginAnswer() {
        lock.lock()
        defer { lock.unlock() }
        input = nil
        pending.removeAll()
        pendingFrames = 0
        level = 0
        endpoint = WidgetSpeechEndpoint()
        openedAt = mach_absolute_time()
        unstampedBuffersToSkip = 3 // Drain the three queue buffers if a route omits host timestamps.
    }

    func connect(_ input: SpeechInput) {
        lock.lock()
        defer { lock.unlock() }
        self.input = input
        for buffer in pending { input.append(buffer) }
        pending.removeAll()
        pendingFrames = 0
    }

    func stopAnswer() -> [AVAudioPCMBuffer] {
        lock.lock()
        defer { lock.unlock() }
        openedAt = nil
        input = nil
        let buffered = pending
        pending.removeAll()
        pendingFrames = 0
        return buffered
    }

    func receive(_ buffer: AudioQueueBufferRef, format: AVAudioFormat, time: AudioTimeStamp) {
        lock.lock()
        defer { lock.unlock() }
        let stamp = time.mFlags.contains(.hostTimeValid) ? time.mHostTime : nil
        guard accepts(stamp) else { return }
        let stride = format.streamDescription.pointee.mBytesPerFrame
        let frames = buffer.pointee.mAudioDataByteSize / stride
        guard frames > 0, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
              let samples = pcm.floatChannelData else { return }
        pcm.frameLength = frames
        memcpy(samples[0], buffer.pointee.mAudioData, Int(frames * stride))
        append(pcm)
    }

    func receive(_ pcm: AVAudioPCMBuffer, hostTime: UInt64) {
        lock.lock()
        defer { lock.unlock() }
        guard accepts(hostTime) else { return }
        append(pcm)
    }

    // Called under the lock for both audio sources.
    private func accepts(_ hostTime: UInt64?) -> Bool {
        guard let openedAt else { return false }
        if let hostTime {
            guard hostTime >= openedAt else { return false }
            unstampedBuffersToSkip = 0
        } else if unstampedBuffersToSkip > 0 {
            unstampedBuffersToSkip -= 1
            return false
        }
        return true
    }

    private func append(_ pcm: AVAudioPCMBuffer) {
        let format = pcm.format
        let frames = pcm.frameLength
        guard frames > 0, let samples = pcm.floatChannelData,
              input != nil || pendingFrames + Int(frames) <= Int(format.sampleRate * 12) else { return }
        // The queue produces mono float PCM. Detect voice even while its transcriber is loading.
        var rms: Float = 0
        vDSP_rmsqv(samples[0], 1, &rms, vDSP_Length(frames))
        let decibels = 20 * log10f(max(rms, 0.00001))
        endpoint.observe(decibels: decibels, duration: Double(frames) / format.sampleRate,
                         now: ProcessInfo.processInfo.systemUptime)
        level = CGFloat(min(1, max(0, (decibels + 55) / 50)))
        if let input { input.append(pcm) }
        else {
            // Preserve the start of this answer while its local transcriber becomes ready.
            pending.append(pcm)
            pendingFrames += Int(frames)
        }
    }
}

/// Audio-only alternative for a background recording grant that rejects the shared playback session.
/// Session changes run on control, conversion runs on samples, and delivery is fenced at stop.
private final class WidgetMicrophoneInput: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    private static let control = DispatchQueue(label: "app.orangedust.capture-session")
    private let samples = DispatchQueue(label: "app.orangedust.capture-samples")
    private let session = AVCaptureSession()
    private let firstBuffer = DispatchSemaphore(value: 0)
    private let receiver: MicrophoneReceiver
    private let delivery = NSLock()
    private var stopped = false
    private var converter: AVAudioConverter?
    private var receivedInput = false
    private let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
    var isRunning: Bool { session.isRunning }

    init(receiver: MicrophoneReceiver) { self.receiver = receiver }

    func start() async throws -> AVAudioFormat {
        try await withCheckedThrowingContinuation { continuation in
            Self.control.async { [self] in
                do {
                    guard let device = AVCaptureDevice.default(for: .audio) else { throw CocoaError(.featureUnsupported) }
                    let input = try AVCaptureDeviceInput(device: device)
                    let output = AVCaptureAudioDataOutput()
                    session.usesApplicationAudioSession = false
                    guard session.canAddInput(input) else { throw CocoaError(.featureUnsupported) }
                    session.addInput(input)
                    guard session.canAddOutput(output) else { throw CocoaError(.featureUnsupported) }
                    session.addOutput(output)
                    output.setSampleBufferDelegate(self, queue: samples)
                    guard !delivery.withLock({ stopped }) else { throw CancellationError() }
                    session.startRunning()
                    guard session.isRunning, firstBuffer.wait(timeout: .now() + 2) == .success,
                          !delivery.withLock({ stopped }) else {
                        throw CocoaError(.featureUnsupported)
                    }
                    continuation.resume(returning: format)
                } catch {
                    session.stopRunning()
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    func stop() {
        // A callback already in flight must finish before another source can open the receiver.
        delivery.withLock { stopped = true }
        firstBuffer.signal()
        Self.control.async { [self] in session.stopRunning() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard #available(iOS 15.4, *), let clock = session.synchronizationClock,
              let description = sample.formatDescription,
              let stream = CMAudioFormatDescriptionGetStreamBasicDescription(description),
              let source = AVAudioFormat(streamDescription: stream), sample.numSamples > 0 else { return }
        let stamp = CMSyncConvertTime(sample.presentationTimeStamp, from: clock, to: CMClockGetHostTimeClock())
        guard stamp.isNumeric else { return }
        let count = AVAudioFrameCount(sample.numSamples)
        guard let pcm = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: count) else { return }
        pcm.frameLength = count
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(count), into: pcm.mutableAudioBufferList) == noErr else { return }
        if converter?.inputFormat != source { converter = AVAudioConverter(from: source, to: format) }
        let capacity = AVAudioFrameCount(ceil(Double(count) * format.sampleRate / source.sampleRate)) + 32
        guard let converter, let mono = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: mono, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return pcm
        }
        guard status != .error, mono.frameLength > 0 else { return }
        if !receivedInput { receivedInput = true; firstBuffer.signal() }
        delivery.withLock {
            if !stopped { receiver.receive(mono, hostTime: CMClockConvertHostTimeToSystemUnits(stamp)) }
        }
    }
}

private final class StudyMicrophone {
    private typealias Settings = (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)
    private let receiver = MicrophoneReceiver()
    private var captureSession: WidgetMicrophoneInput?
    private var queue: AudioQueueRef?
    private var format: AVAudioFormat?
    private var settings: Settings?
    private var previous: Settings?
    private var active = false
    private var mutedByUs = false
    private var keepWarm = false

    var activity: (level: CGFloat, endpoint: WidgetSpeechEndpoint) { receiver.activity }

    var runningFormat: AVAudioFormat? {
        if let captureSession, captureSession.isRunning { return format }
        guard let queue else { return nil }
        var running: UInt32 = 0
        var size = UInt32(MemoryLayout.size(ofValue: running))
        guard AudioQueueGetProperty(queue, kAudioQueueProperty_IsRunning, &running, &size) == noErr,
              running != 0 else { return nil }
        return format
    }

    func prepare(background: Bool, reuseOnly: Bool = false) throws -> AVAudioFormat {
        if let format = runningFormat { return format }
        guard !reuseOnly else { throw CocoaError(.featureUnsupported) }
        if queue != nil || captureSession != nil { close() }
        let session = AVAudioSession.sharedInstance()
        previous = (session.category, session.mode, session.categoryOptions)
        keepWarm = background
        do {
            let config: Settings = background ? (.playAndRecord, .default, [.mixWithOthers]) : (.record, .measurement, [])
            try session.setCategory(config.0, mode: config.1, options: config.2)
            settings = config
            try session.setActive(true)
            active = true
            let rate = session.sampleRate
            guard rate > 0, let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: true)
            else { throw CocoaError(.featureUnsupported) }
            try openQueue(format)
            self.format = format
            return format
        } catch {
            close()
            throw error
        }
    }

    @MainActor func prepareCaptureSession() async throws -> AVAudioFormat {
        let source = WidgetMicrophoneInput(receiver: receiver)
        captureSession = source
        keepWarm = true
        let negotiated = try await source.start()
        guard captureSession === source, !Task.isCancelled else { throw CancellationError() }
        format = negotiated
        return negotiated
    }

    func beginAnswer() throws {
        if #available(iOS 17, *), mutedByUs {
            try AVAudioApplication.shared.setInputMuted(false)
            mutedByUs = false
        }
        receiver.beginAnswer()
    }

    func connect(_ input: SpeechInput) { receiver.connect(input) }

    @discardableResult
    func mute() -> [AVAudioPCMBuffer] {
        // Disconnect first and wait for any in-flight delivery before returning from Send.
        let buffered = receiver.stopAnswer()
        guard queue != nil || captureSession != nil else { return buffered }
        if keepWarm, #available(iOS 17, *) {
            do {
                if !AVAudioApplication.shared.isInputMuted {
                    try AVAudioApplication.shared.setInputMuted(true)
                    mutedByUs = true
                }
                return buffered
            } catch { /* Stop the hardware if iOS cannot mute it. */ }
        }
        close()
        return buffered
    }

    func close() {
        captureSession?.stop()
        captureSession = nil
        _ = receiver.stopAnswer()
        if let queue { AudioQueueDispose(queue, true) }
        queue = nil
        format = nil
        let session = AVAudioSession.sharedInstance()
        if active { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
        active = false
        if #available(iOS 17, *), mutedByUs {
            try? AVAudioApplication.shared.setInputMuted(false)
        }
        mutedByUs = false
        if let previous, let settings, session.category == settings.0, session.mode == settings.1,
           session.categoryOptions == settings.2 {
            try? session.setCategory(previous.0, mode: previous.1, options: previous.2)
        }
        settings = nil
        previous = nil
    }

    private func openQueue(_ format: AVAudioFormat) throws {
        func check(_ status: OSStatus) throws {
            if status != noErr { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        }
        var created: AudioQueueRef?
        try check(AudioQueueNewInputWithDispatchQueue(&created, format.streamDescription, 0,
            DispatchQueue(label: "app.orangedust.widget.microphone")) { [receiver] queue, buffer, time, _, _ in
            receiver.receive(buffer, format: format, time: time.pointee)
            AudioQueueEnqueueBuffer(queue, buffer, 0, nil)
        })
        guard let created else { throw CocoaError(.featureUnsupported) }
        queue = created
        let bytes = 1024 * format.streamDescription.pointee.mBytesPerFrame
        for _ in 0..<3 {
            var buffer: AudioQueueBufferRef?
            try check(AudioQueueAllocateBuffer(created, bytes, &buffer))
            guard let buffer else { throw CocoaError(.featureUnsupported) }
            try check(AudioQueueEnqueueBuffer(created, buffer, 0, nil))
        }
        try check(AudioQueueStart(created, nil))
    }

    deinit { close() }
}

/// Each answer owns its recognition request, endpoint detector, and transcript.
private final class SpeechRecording {
    let input: SpeechInput
    private let recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?

    init(recognizer: SFSpeechRecognizer?, stream: SpeechStream?) {
        input = SpeechInput(stream: stream)
        self.recognizer = recognizer
    }

    func start(format: AVAudioFormat, result: @escaping (String, Bool, Bool) -> Void) throws {
        input.request.requiresOnDeviceRecognition = true
        input.request.shouldReportPartialResults = true
        input.request.taskHint = .dictation
        if let stream = input.stream {
            do { try stream.start(format: format, result: result); return }
            catch {
                guard recognizer != nil else { throw error }
                stream.cancel()
                input.stream = nil
            }
        }
        task = recognizer?.recognitionTask(with: input.request) { recognition, error in
            let text = recognition?.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            result(text, recognition?.isFinal == true, error != nil)
        }
    }

    func close() {
        input.end()
        task?.cancel()
        task = nil
        input.stream?.cancel()
    }
}

private protocol SpeechStream: AnyObject {
    func start(format: AVAudioFormat, result: @escaping (String, Bool, Bool) -> Void) throws
    func append(_ buffer: AVAudioPCMBuffer)
    func finishInput()
    func cancel()
}

@available(iOS 26, *)
private final class OnDeviceSpeechTranscription: SpeechStream {
    @MainActor private static var download: Task<Void, Never>?

    @MainActor static func installedModule(for requestedLocale: Locale) async -> SpeechTranscriber? {
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: requestedLocale) else { return nil }
        let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        if await SpeechTranscriber.installedLocales.contains(locale) { return module }
        switch await AssetInventory.status(forModules: [module]) {
        case .installed: return module
        case .supported, .downloading:
            if download == nil {
                download = Task {
                    defer { download = nil }
                    do {
                        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                            try await request.downloadAndInstall()
                        }
                    } catch { /* Use the installed legacy recognizer until the asset is ready. */ }
                }
            }
            return nil
        default: return nil
        }
    }

    static func prepare(_ module: SpeechTranscriber) async -> OnDeviceSpeechTranscription? {
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { return nil }
        let session = OnDeviceSpeechTranscription(module: module, format: format)
        do { try await session.analyzer.prepareToAnalyze(in: format); return session }
        catch { return nil }
    }

    private let module: SpeechTranscriber
    private let analyzer: SpeechAnalyzer
    private let format: AVAudioFormat
    private var converter: AVAudioConverter?
    private let channel = AsyncThrowingStream<AnalyzerInput, Error>.makeStream()
    private var analysis: Task<Void, Never>?
    private var results: Task<Void, Never>?

    private init(module: SpeechTranscriber, format: AVAudioFormat) {
        self.module = module
        self.analyzer = SpeechAnalyzer(modules: [module])
        self.format = format
    }

    func start(format source: AVAudioFormat, result: @escaping (String, Bool, Bool) -> Void) throws {
        guard let converter = AVAudioConverter(from: source, to: format) else { throw CocoaError(.featureUnsupported) }
        self.converter = converter
        results = Task { [module] in
            var committed = ""
            do {
                for try await segment in module.results {
                    let words = String(segment.text.characters)
                    let combined = [committed, words].filter { !$0.isEmpty }.joined(separator: " ")
                    if segment.isFinal { committed = combined }
                    if !Task.isCancelled { result(combined, false, false) }
                }
                if !Task.isCancelled { result(committed, true, false) }
            } catch {
                if !Task.isCancelled { result("", false, true) }
            }
        }
        analysis = Task { [analyzer, channel] in
            do {
                try await analyzer.start(inputSequence: channel.stream)
                try Task.checkCancellation()
                try await analyzer.finalizeAndFinishThroughEndOfInput()
            } catch {
                if !Task.isCancelled { result("", false, true) }
                await analyzer.cancelAndFinishNow()
            }
        }
    }

    // Called under SpeechInput's lock. Convert into owned storage before the engine reuses its tap buffer.
    func append(_ buffer: AVAudioPCMBuffer) {
        guard let converter, buffer.frameLength > 0 else { return }
        let frames = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames) + 32) else { return }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        if status == .error {
            channel.continuation.finish(throwing: error ?? CocoaError(.coderInvalidValue))
        } else if converted.frameLength > 0 {
            channel.continuation.yield(AnalyzerInput(buffer: converted))
        }
    }

    func finishInput() { channel.continuation.finish() }

    func cancel() {
        results?.cancel()
        analysis?.cancel()
        channel.continuation.finish()
        Task { [analyzer] in await analyzer.cancelAndFinishNow() }
    }
}
