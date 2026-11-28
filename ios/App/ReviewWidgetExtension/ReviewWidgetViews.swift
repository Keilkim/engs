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

// MARK: - Home Screen / StandBy

struct ReviewCardView: View {
    let snapshot: ReviewSnapshot

    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode
    /// False in StandBy (and when tinted without a background): type gets bigger and plainer there.
    @Environment(\.showsWidgetContainerBackground) private var showsBackground

    private var isSmall: Bool { family == .systemSmall }
    private var fullColor: Bool { renderingMode == .fullColor }

    var body: some View {
        VStack(alignment: .leading, spacing: isSmall ? 6 : 8) {
            header
            switch snapshot.state {
            case .noDeck:
                emptyState(title: "앱을 열어 카드를 받아오세요", subtitle: nil)
            case .signedOut:
                emptyState(title: "앱에서 로그인해 주세요", subtitle: "복습 카드가 여기 떠요")
            case .moreInApp:
                emptyState(title: "나머지는 앱에서 이어가요", subtitle: "\(snapshot.remaining)개 남았어요")
            case .finished:
                emptyState(title: "오늘 복습을 다 했어요", subtitle: "내일 또 만나요")
            case let .card(card, revealed):
                cardBody(card, revealed: revealed)
                Spacer(minLength: 0)
                actions(card, revealed: revealed)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text("오늘 복습")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                if snapshot.target > 0 {
                    Text("\(snapshot.done)/\(snapshot.target)")
                        .font(.caption.weight(.bold))
                        .monospacedDigit()
                }
            }
            if snapshot.target > 0 {
                ProgressSegments(done: snapshot.done, target: snapshot.target)
            }
        }
    }

    @ViewBuilder
    private func cardBody(_ card: ReviewCard, revealed: Bool) -> some View {
        let wordSize: CGFloat = {
            if !showsBackground { return revealed ? 30 : 40 }
            if isSmall { return revealed ? 22 : 28 }
            return revealed ? 28 : 34
        }()
        let word = Text(card.word)
            .font(.system(size: wordSize, weight: .bold))
            .lineLimit(2)
            .minimumScaleFactor(0.5)
            .foregroundStyle(.primary)

        if isSmall {
            VStack(alignment: .leading, spacing: 2) {
                word
                if revealed { meaning(card, lines: showsBackground ? 2 : 1) }
            }
        } else {
            HStack(alignment: .center, spacing: 14) {
                word.frame(maxWidth: .infinity, alignment: .leading)
                if revealed {
                    meaning(card, lines: 3).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .frame(maxHeight: .infinity)
        }
    }

    @ViewBuilder
    private func meaning(_ card: ReviewCard, lines: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let hint = card.lemmaHint {
                Text(hint)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Text(card.definition)
                .font(isSmall ? .footnote : .subheadline)
                .lineLimit(lines)
                .minimumScaleFactor(0.8)
        }
    }

    @ViewBuilder
    private func actions(_ card: ReviewCard, revealed: Bool) -> some View {
        if revealed {
            HStack(spacing: 6) {
                Button(intent: AnswerReviewIntent(reviewId: card.reviewId, correct: false)) {
                    ActionLabel(title: "몰라요", style: .quiet, fullColor: fullColor)
                }
                Button(intent: AnswerReviewIntent(reviewId: card.reviewId, correct: true)) {
                    ActionLabel(title: "기억나요", style: .strong, fullColor: fullColor)
                }
            }
            .buttonStyle(.plain)
        } else {
            Button(intent: RevealDefinitionIntent(reviewId: card.reviewId)) {
                ActionLabel(title: "뜻 보기", style: .quiet, fullColor: fullColor)
            }
            .buttonStyle(.plain)
        }
    }

    private func emptyState(title: String, subtitle: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Spacer(minLength: 0)
            Text(title)
                .font(.system(size: showsBackground ? (isSmall ? 17 : 20) : 24, weight: .bold))
                .lineLimit(3)
                .minimumScaleFactor(0.7)
            if let subtitle {
                Text(subtitle)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
    }
}

private struct ActionLabel: View {
    enum Style { case quiet, strong }

    let title: String
    let style: Style
    let fullColor: Bool

    var body: some View {
        Text(title)
            .font(.subheadline.weight(.bold))
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, minHeight: 32)
            .foregroundStyle(foreground)
            .background(background, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var foreground: Color {
        guard fullColor else { return .primary }
        return style == .strong ? .white : .primary
    }

    private var background: Color {
        guard fullColor else { return Color.primary.opacity(style == .strong ? 0.3 : 0.14) }
        return style == .strong ? WidgetPalette.orange : Color.primary.opacity(0.08)
    }
}

/// Thin bar split into one segment per card of today's goal; one continuous bar when the goal is large.
struct ProgressSegments: View {
    let done: Int
    let target: Int

    @Environment(\.widgetRenderingMode) private var renderingMode

    private var fill: Color { renderingMode == .fullColor ? WidgetPalette.orange : .primary }

    var body: some View {
        let filled = min(done, target)
        Group {
            if target <= 12 {
                HStack(spacing: 2) {
                    ForEach(0..<target, id: \.self) { index in
                        Capsule()
                            .fill(index < filled ? fill : Color.primary.opacity(0.15))
                    }
                }
            } else {
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.primary.opacity(0.15))
                        Capsule().fill(fill)
                            .frame(width: proxy.size.width * CGFloat(filled) / CGFloat(max(target, 1)))
                    }
                }
            }
        }
        .frame(height: 3)
        .widgetAccentable()
    }
}

// MARK: - Lock Screen

struct ReviewLockView: View {
    let snapshot: ReviewSnapshot

    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryCircular: circular
        default: rectangular
        }
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            switch snapshot.state {
            case .noDeck:
                Text("오늘 복습").font(.headline).widgetAccentable()
                Text("앱을 열어 카드를 받아오세요").font(.caption).lineLimit(2)
            case .signedOut:
                Text("오늘 복습").font(.headline).widgetAccentable()
                Text("앱에서 로그인해 주세요").font(.caption).lineLimit(2)
            case .moreInApp:
                Text("복습 \(snapshot.remaining)개 남음")
                    .font(.headline)
                    .widgetAccentable()
                Text("앱에서 이어가요").font(.caption).lineLimit(1)
            case .finished:
                Text("오늘 복습").font(.headline).widgetAccentable()
                Text("다 했어요").font(.system(size: 20, weight: .bold))
            case .card:
                Text("복습 \(snapshot.remaining)개 남음")
                    .font(.headline)
                    .widgetAccentable()
                if let word = snapshot.nextWord {
                    Text(word)
                        .font(.system(size: 22, weight: .bold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var circular: some View {
        switch snapshot.state {
        case .finished:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "checkmark")
                    .font(.system(size: 22, weight: .bold))
                    .widgetAccentable()
            }
            .accessibilityLabel("오늘 복습을 다 했어요")
        case .noDeck:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "rectangle.stack")
                    .font(.system(size: 20, weight: .semibold))
            }
            .accessibilityLabel("앱을 열어 카드를 받아오세요")
        case .signedOut:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "person.crop.circle")
                    .font(.system(size: 20, weight: .semibold))
            }
            .accessibilityLabel("앱에서 로그인해 주세요")
        case .card, .moreInApp:
            if snapshot.target > 0 {
                Gauge(value: Double(min(snapshot.done, snapshot.target)), in: 0...Double(snapshot.target)) {
                    Text("복습")
                } currentValueLabel: {
                    Text("\(snapshot.remaining)")
                        .font(.system(size: 20, weight: .bold))
                        .monospacedDigit()
                }
                .gaugeStyle(.accessoryCircularCapacity)
                .widgetAccentable()
                .accessibilityLabel("복습 \(snapshot.remaining)개 남음")
            } else {
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Text("\(snapshot.remaining)")
                            .font(.system(size: 22, weight: .bold))
                            .monospacedDigit()
                        Text("남음").font(.caption2)
                    }
                }
                .accessibilityLabel("복습 \(snapshot.remaining)개 남음")
            }
        }
    }
}
