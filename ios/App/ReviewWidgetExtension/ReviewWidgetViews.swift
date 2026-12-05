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
            ViewThatFits(in: .vertical) {
                face(turn, compact: false)
                face(turn, compact: true)
                VStack(spacing: 4) {
                    ReviewReadingView(turn: turn)
                    if turn.phase != .choice { controls(turn) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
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
                    Text("오늘 복습").font(.caption).foregroundStyle(.secondary)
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
        guard turn.phase != .recall else { return margins }
        let side: CGFloat = small ? 13 : 16
        return EdgeInsets(top: min(margins.top, 10), leading: min(margins.leading, side),
                          bottom: min(margins.bottom, 10), trailing: min(margins.trailing, side))
    }

    @ViewBuilder
    private func face(_ turn: WidgetTurn, compact: Bool) -> some View {
        switch turn.phase {
        case .choice:
            VStack(alignment: .leading, spacing: compact ? 3 : 5) {
                Text(verbatim: turn.prompt.word)
                    .font(compact ? .subheadline.bold() : .headline)
                    .fixedSize(horizontal: false, vertical: true)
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
            .accessibilityValue("\(turn.prompt.word), \(turn.prompt.definition)")
        case .recall, .compare:
            wordFace(turn, compact: compact)
        }
    }

    private func wordFace(_ turn: WidgetTurn, compact: Bool) -> some View {
        let recall = turn.phase == .recall
        let recallSize: CGFloat = compact ? 21 : (showsBackground && small ? 28 : 34)
        return VStack(alignment: .leading, spacing: compact ? 2 : 4) {
            HStack {
                switch turn.phase {
                case .study: Text("이 뜻이었어요")
                case .compare: Text("떠올린 뜻과 비교해요")
                default: Text(turn.scheduled ? "오늘 복습" : turn.sample ? "샘플 연습" : "단어 연습")
                }
                Spacer(minLength: 2)
                if turn.scheduled && snapshot.target > 0 {
                    Text("\(snapshot.done)/\(snapshot.target)").monospacedDigit()
                }
            }
            .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            if recall {
                if turn.scheduled && snapshot.target > 0 {
                    ProgressView(value: Double(min(snapshot.done, snapshot.target)), total: Double(snapshot.target))
                        .tint(renderingMode == .fullColor ? WidgetPalette.orange : .primary)
                }
                Spacer(minLength: 0)
            }
            Text(verbatim: turn.prompt.word)
                .font(.system(size: recall ? recallSize : compact ? 15 : 19, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
            if !recall {
                if let base = turn.prompt.lemma, !base.isEmpty {
                    Text("→ \(base)").font(.caption2).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(verbatim: turn.prompt.definition).font(compact ? .caption : .footnote)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            if turn.phase == .study { actionLabel("다음 카드", strong: true) }
            else { controls(turn) }
        }
        .multilineTextAlignment(.leading)
    }

    private func controls(_ turn: WidgetTurn) -> some View {
        HStack(spacing: 4) {
            switch turn.phase {
            case .recall:
                action(turn, .forgot, "기억 안 나요")
                action(turn, .remember, "기억나요", strong: true)
            case .compare:
                action(turn, .missed, "다시 볼래요")
                action(turn, .matched, "맞혔어요", strong: true)
            case .study: action(turn, .next, "다음 카드", strong: true)
            case .choice: EmptyView()
            }
        }
    }

    private func action(_ turn: WidgetTurn, _ value: ReviewAction, _ label: String, strong: Bool = false) -> some View {
        Button(intent: ReviewActionIntent(turn, value)) { actionLabel(label, strong: strong) }.buttonStyle(.plain)
    }

    private func actionLabel(_ label: String, strong: Bool) -> some View {
        Text(label)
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
