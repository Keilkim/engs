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
    @Environment(\.showsWidgetContainerBackground) private var showsBackground
    private var small: Bool { family == .systemSmall }

    var body: some View {
        VStack(alignment: .leading, spacing: small ? 4 : 6) {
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
            case let .card(turn):
                if turn.phase == .study {
                    Button(intent: ReviewActionIntent(turn, .next)) {
                        VStack(alignment: .leading, spacing: small ? 4 : 6) { card(turn) }
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("다음 카드")
                    .accessibilityValue("\(turn.prompt.word), \(turn.prompt.definition)")
                } else {
                    card(turn)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder
    private func card(_ turn: WidgetTurn) -> some View {
        if turn.phase == .choice {
            Text(turn.prompt.word).font(.headline).lineLimit(1).minimumScaleFactor(0.65)
            Text("어느 뜻이었나요?").font(.caption).foregroundStyle(.secondary)
            let layout = small ? AnyLayout(VStackLayout(spacing: 3)) : AnyLayout(HStackLayout(spacing: 6))
            layout {
                ForEach(Array(turn.options.enumerated()), id: \.offset) { index, option in
                    action(turn, index == 0 ? .first : .second, option, meaning: true)
                }
            }
            Button(intent: ReviewActionIntent(turn, .forgot)) {
                Text("잘 모르겠어요").font(.caption2).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 18)
            }.buttonStyle(.plain)
        } else {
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
            if turn.scheduled && snapshot.target > 0 && turn.phase == .recall {
                ProgressView(value: Double(min(snapshot.done, snapshot.target)), total: Double(snapshot.target))
                    .tint(renderingMode == .fullColor ? WidgetPalette.orange : .primary)
            }
            Spacer(minLength: 0)
            Text(turn.prompt.word)
                .font(.system(size: turn.phase == .recall ? (showsBackground && small ? 28 : 34) : 22, weight: .bold))
                .lineLimit(turn.phase == .recall ? 2 : 1).minimumScaleFactor(0.55)
            if turn.phase != .recall {
                if let base = turn.prompt.lemma, !base.isEmpty {
                    Text("→ \(base)").font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Text(turn.prompt.definition).font(small ? .footnote : .body)
                    .lineLimit(small ? 3 : 4).minimumScaleFactor(0.75)
            }
            Spacer(minLength: 0)
            HStack(spacing: 5) {
                switch turn.phase {
                case .recall:
                    action(turn, .forgot, "기억 안 나요")
                    action(turn, .remember, "기억나요", strong: true)
                case .compare:
                    action(turn, .missed, "다시 볼래요")
                    action(turn, .matched, "맞혔어요", strong: true)
                case .study:
                    actionLabel("다음 카드", strong: true)
                case .choice: EmptyView()
                }
            }
        }
    }

    private func action(_ turn: WidgetTurn, _ value: ReviewAction, _ label: String,
                        strong: Bool = false, meaning: Bool = false) -> some View {
        Button(intent: ReviewActionIntent(turn, value)) {
            actionLabel(label, strong: strong, meaning: meaning)
        }.buttonStyle(.plain)
    }

    private func actionLabel(_ label: String, strong: Bool, meaning: Bool = false) -> some View {
        Text(label)
            .font((small ? Font.footnote : .subheadline).weight(.semibold))
            .lineLimit(meaning ? (small ? 2 : 3) : 1).minimumScaleFactor(0.72)
            .padding(.horizontal, 3)
            .frame(maxWidth: .infinity, minHeight: small && meaning ? 24 : 32)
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
