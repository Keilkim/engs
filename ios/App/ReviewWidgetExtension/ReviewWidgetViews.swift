import SwiftUI
import WidgetKit

enum WidgetPalette {
    static let orange = Color(red: 0xF4 / 255, green: 0x77 / 255, blue: 0x16 / 255)
    static let background = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x1D / 255, green: 0x1D / 255, blue: 0x1F / 255, alpha: 1)
            : UIColor(red: 0xF4 / 255, green: 0xF2 / 255, blue: 0xED / 255, alpha: 1)
    })
}

private struct PendingButtonStyle<Pending: View>: ToggleStyle {
    let pending: Pending

    @ViewBuilder func makeBody(configuration: Configuration) -> some View {
        if configuration.isOn {
            pending
        } else {
            configuration.label
        }
    }
}

struct ReviewCardView: View {
    let snapshot: ReviewSnapshot
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode
    @Environment(\.widgetContentMargins) private var margins
    @Environment(\.showsWidgetContainerBackground) private var showsBackground
    private var small: Bool { family == .systemSmall }

    var body: some View {
        switch snapshot.state {
        case let .card(turn):
            VStack(spacing: 4) {
                ViewThatFits(in: .vertical) {
                    face(turn, compact: false)
                    face(turn, compact: true)
                    VStack(spacing: 4) {
                        if turn.phase == .study || turn.phase == .compare { feedbackLabel(turn) }
                        ReviewReadingView(turn: turn)
                        if turn.phase == .study || turn.phase == .compare { controls(turn) }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: turn.phase == .recall ? .center : .topLeading)
                if turn.phase == .recall {
                    recallControls(turn).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(cardInsets(for: turn))
        default:
            VStack(alignment: .leading, spacing: 4) {
                switch snapshot.state {
                case .noDeck:
                    Text("위젯 연결").font(.caption).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Text("앱과 연결하기").font(.headline)
                    Text("탭해서 첫 단어를 불러오세요").font(.caption)
                case .signedOut:
                    Spacer(minLength: 0)
                    Text("로그인").font(.headline)
                    Text("앱에서 쓰는 계정으로 연결하세요").font(.caption)
                case .empty:
                    Text("단어장").font(.caption).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Text("탭해서 단어를 불러오세요").font(.headline)
                case .card: EmptyView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(margins)
        }
    }

    private func cardInsets(for turn: WidgetTurn) -> EdgeInsets {
        // A small card needs the full width of its three bottom touch targets.
        let side: CGFloat = small ? (turn.phase == .recall ? 7 : 13) : 16
        return EdgeInsets(top: min(margins.top, 10), leading: min(margins.leading, side),
                          bottom: min(margins.bottom, turn.phase == .recall ? 6 : 10), trailing: min(margins.trailing, side))
    }

    @ViewBuilder
    private func face(_ turn: WidgetTurn, compact: Bool) -> some View {
        switch turn.phase {
        case .recall:
            Text(verbatim: turn.prompt.word)
                .font(compact ? .headline : (showsBackground && small ? Font.title : .largeTitle).bold())
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        case .choice where small:
            VStack(alignment: .leading, spacing: 2) {
                Text("무점수").font(.caption2).foregroundStyle(.secondary)
                ReviewReadingView(turn: turn)
            }
        case .choice:
            VStack(alignment: .leading, spacing: compact ? 3 : 5) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(verbatim: turn.prompt.word)
                        .font(compact ? .subheadline.bold() : .headline)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Text("무점수").font(.caption2).foregroundStyle(.secondary).fixedSize()
                }
                ForEach(Array(turn.options.enumerated()), id: \.offset) { index, option in
                    Button(intent: ReviewActionIntent(turn, index == 0 ? .first : .second)) {
                        Text(verbatim: option)
                            .font((compact ? Font.caption : .footnote).weight(.medium))
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 7).padding(.vertical, compact ? 2 : 4)
                            .frame(maxWidth: .infinity, minHeight: compact ? 25 : 31, maxHeight: .infinity, alignment: .leading)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 9))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                Button(intent: ReviewActionIntent(turn, .forgot)) {
                    Text("잘 모르겠어요").font(.caption).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: compact ? 18 : 22)
                }.buttonStyle(.plain)
            }
        case .study:
            Button(intent: ReviewActionIntent(turn, .next)) {
                wordFace(turn, compact: compact)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("다음 카드")
            .accessibilityValue("\(feedback(turn)), \(turn.prompt.word), \(turn.prompt.definition)")
        case .compare:
            wordFace(turn, compact: compact)
        }
    }

    private func wordFace(_ turn: WidgetTurn, compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 2 : 4) {
            feedbackLabel(turn)
            Text(verbatim: turn.prompt.word)
                .font(.system(size: compact ? 15 : 19, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
            if let base = turn.prompt.lemma, !base.isEmpty {
                Text("→ \(base)").font(.caption2).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: turn.prompt.definition).font(compact ? .caption : .footnote)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if turn.phase == .study { actionLabel("다음 카드", strong: true) }
            else { controls(turn) }
        }
        .multilineTextAlignment(.leading)
    }

    private func feedback(_ turn: WidgetTurn) -> String {
        if let score = turn.score {
            return "\(score)/10점 · " + (score >= WidgetReviewData.passingVoiceScore ? "통과" : "다시 복습")
        }
        return turn.ungraded || turn.phase == .compare ? "카드보기 · 무점수" : "다시 복습"
    }

    private func feedbackLabel(_ turn: WidgetTurn) -> some View {
        Text(verbatim: feedback(turn))
            .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            .lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func controls(_ turn: WidgetTurn) -> some View {
        switch turn.phase {
        case .recall: recallControls(turn)
        case .compare, .study: action(turn, .next, "다음 카드", strong: true)
        case .choice: EmptyView()
        }
    }

    private func recallControls(_ turn: WidgetTurn) -> some View {
        let state = snapshot.voice.state
        return VStack(spacing: 8) {
            if state.canSend {
                Label(state.statusLabel, systemImage: state == .readyToSend ? "checkmark" : state.symbol)
                    .font(.caption.weight(.medium)).foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.75)
            } else if (state == .failed || state == .needsSetup), let message = snapshot.voice.message {
                Text(verbatim: message).font(.caption2).foregroundStyle(.secondary)
                    .lineLimit(2).minimumScaleFactor(0.75).multilineTextAlignment(.center)
            }
            HStack(alignment: .bottom, spacing: 4) {
                recallAction(turn, .forgot, title: "모르겠음", wrapped: "모르\n겠음")
                    .frame(minWidth: 0, maxWidth: .infinity)
                microphoneButton(turn, state: state)
                    .frame(minWidth: 0, maxWidth: .infinity)
                recallAction(turn, .showCard, title: "카드보기", wrapped: "카드\n보기")
                    .frame(minWidth: 0, maxWidth: .infinity)
                    .accessibilityHint("점수 없이 뜻을 확인해요")
            }
        }
    }

    @ViewBuilder
    private func microphoneButton(_ turn: WidgetTurn, state: VoiceCaptureStatus.State) -> some View {
        if #available(iOS 18.0, *) {
            if (state == .retryAvailable || state == .retryGrade), let attempt = snapshot.voice.attemptID {
                Toggle(isOn: false, intent: WidgetRetryGradeIntent(turn, attemptID: attempt)) {
                    voiceLabel(state.buttonLabel, symbol: state.symbol, emphasized: true, iconOnMedium: false)
                }
                .toggleStyle(PendingButtonStyle(pending: gradingLabel))
                .accessibilityHint("방금 보낸 답을 다시 채점해요")
            } else if state.isActive && !state.canSend {
                // A disabled control can leave its tap to the widget's default app link.
                Button(intent: RefreshVoiceStatusIntent()) {
                    if state.isSubmitting {
                        gradingLabel
                    } else {
                        voiceLabel(state.buttonLabel, symbol: voiceIcon(state), emphasized: state == .unmuting)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityHint("현재 상태를 다시 확인해요")
            } else if state.canSend {
                // WidgetKit can show the toggle's submitted appearance before the intent reloads the timeline.
                let label = voiceLabel(state.buttonLabel, symbol: "paperplane.fill", emphasized: true)
                Group {
                    if let attempt = snapshot.voice.attemptID, VoiceCaptureStatus.unreachableMicrophoneTarget != attempt {
                        Toggle(isOn: false, intent: WidgetStudyMicrophoneIntent(submitting: turn.reviewId, token: turn.token, attempt: attempt)) { label }
                    } else {
                        Toggle(isOn: false, intent: WidgetRecordIntent(reviewID: turn.reviewId, token: turn.token, stopOnly: true, attemptID: snapshot.voice.attemptID)) { label }
                    }
                }
                .toggleStyle(PendingButtonStyle(pending: gradingLabel))
            } else if state != .needsSetup && VoiceCaptureStatus.voiceEnabledForCurrentDeck {
                let pending = state.microphoneStartState
                Group {
                    if let window = snapshot.voice.studyWindowID, state == .muted, VoiceCaptureStatus.unreachableMicrophoneTarget != window.uuidString {
                        Toggle(isOn: false, intent: WidgetStudyMicrophoneIntent(resuming: turn, window: window)) {
                            voiceLabel(state.buttonLabel, symbol: "mic.fill")
                        }
                    } else {
                        Toggle(isOn: false, intent: WidgetRecordIntent(turn)) {
                            voiceLabel(state.buttonLabel, symbol: state.symbol)
                        }
                    }
                }
                .toggleStyle(PendingButtonStyle(pending: voiceLabel(pending.buttonLabel, symbol: voiceIcon(pending), emphasized: pending == .unmuting)))
            } else {
                openVoiceApp(turn, title: "앱에서 설정")
            }
        } else {
            openVoiceApp(turn, title: "앱에서 말하기")
        }
    }

    private func openVoiceApp(_ turn: WidgetTurn, title: String) -> some View {
        Button(intent: WidgetVoiceIntent(turn)) {
            voiceLabel(title, symbol: "arrow.up.forward.app")
        }
        .buttonStyle(.plain)
    }

    private var gradingLabel: some View {
        voiceLabel("채점 중", symbol: "paperplane.fill", emphasized: true, flying: true)
    }

    private func voiceIcon(_ state: VoiceCaptureStatus.State) -> String {
        small && state == .preparing ? "hourglass" : state.symbol
    }

    private func voiceLabel(_ title: String, symbol: String, emphasized: Bool = false, flying: Bool = false, iconOnMedium: Bool = true) -> some View {
        HStack(spacing: 4) {
            if flying {
                VoiceSendPlane().frame(width: 19, height: 22)
                    .accessibilityHidden(true)
            } else if small || iconOnMedium {
                Image(systemName: symbol).font(small ? .body.weight(.semibold) : .footnote)
                    .accessibilityHidden(true)
            }
            if !small {
                Text(verbatim: title).lineLimit(iconOnMedium ? 2 : 1).minimumScaleFactor(0.7).multilineTextAlignment(.center)
            }
        }
        .padding(.horizontal, 1)
        .font((small ? Font.caption : .subheadline).weight(.semibold))
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .foregroundStyle(Color.primary)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(renderingMode == .fullColor ? WidgetPalette.orange.opacity(emphasized ? 0.36 : 0.18)
                    : Color.primary.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        .contentShape(Rectangle())
        .accessibilityLabel(Text(verbatim: title))
    }

    private func recallAction(_ turn: WidgetTurn, _ action: ReviewAction, title: String, wrapped: String) -> some View {
        let label = Group {
            if small {
                Image(systemName: action == .showCard ? "rectangle.stack" : "questionmark")
                    .font(.body.weight(.semibold))
            } else {
                ViewThatFits(in: .horizontal) {
                    Text(verbatim: title).fixedSize()
                    Text(verbatim: wrapped).lineLimit(2).minimumScaleFactor(0.65)
                }
            }
        }
        .font(.footnote.weight(.semibold))
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        .contentShape(Rectangle())

        return Group {
            if #available(iOS 18, *) {
                Toggle(isOn: false, intent: WidgetSilentAnswerIntent(turn, action)) { label }
                    .toggleStyle(PendingButtonStyle(pending: label.background(.primary.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))))
            } else {
                Button(intent: ReviewActionIntent(turn, action)) { label }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: title))
    }

    private func action(_ turn: WidgetTurn, _ value: ReviewAction, _ label: String, strong: Bool = false) -> some View {
        Button(intent: ReviewActionIntent(turn, value)) { actionLabel(label, strong: strong) }.buttonStyle(.plain)
    }

    private func actionLabel(_ label: String, strong: Bool) -> some View {
        Group {
            if small {
                Label(label, systemImage: "arrow.right").labelStyle(.iconOnly)
            } else {
                Text(label)
            }
        }
            .font((small ? Font.footnote : .subheadline).weight(.semibold))
            .lineLimit(1).minimumScaleFactor(0.75)
            .padding(.horizontal, 3)
            .frame(maxWidth: .infinity, minHeight: 30)
            .foregroundStyle(strong && renderingMode == .fullColor ? Color.white : .primary)
            .background(strong ? (renderingMode == .fullColor ? WidgetPalette.orange : .primary.opacity(0.25))
                        : Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 9))
    }
}

struct ReviewLockView: View {
    let snapshot: ReviewSnapshot
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch snapshot.state {
        case .noDeck:
            status("앱과 연결하기", icon: "link")
        case .signedOut:
            status("로그인", icon: "person.crop.circle")
        case .empty:
            status("탭해서 단어를 불러오세요", icon: "text.book.closed")
        case let .card(turn):
            let label = turn.scheduled ? "복습 \(snapshot.remaining)개 남음" : (turn.sample ? "샘플 연습" : "단어 연습")
            if family == .accessoryRectangular {
                VStack(alignment: .leading) {
                    Text(label).font(.caption.weight(.semibold))
                    Text(turn.prompt.word).font(.headline).lineLimit(1).minimumScaleFactor(0.65)
                }.frame(maxWidth: .infinity, alignment: .leading)
            } else if turn.scheduled && snapshot.target > 0 {
                Gauge(value: Double(min(snapshot.done, snapshot.target)), in: 0...Double(snapshot.target)) {
                    Text("복습")
                } currentValueLabel: { Text("\(snapshot.remaining)").monospacedDigit() }
                    .gaugeStyle(.accessoryCircularCapacity).accessibilityLabel(label)
            } else {
                status(label, icon: "repeat")
            }
        }
    }

    @ViewBuilder
    private func status(_ label: String, icon: String) -> some View {
        if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: icon).widgetAccentable()
            }.accessibilityLabel(label)
        } else {
            Label(label, systemImage: icon).font(.headline).widgetAccentable()
        }
    }
}
