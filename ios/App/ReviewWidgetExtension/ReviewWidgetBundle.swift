import SwiftUI
import WidgetKit

@main
struct ReviewWidgetBundle: WidgetBundle {
    var body: some Widget {
        ReviewCardWidget()
        ReviewLockWidget()
        if #available(iOS 18.0, *) { WidgetVoiceActivity() }
    }
}

/// Home Screen (small, medium) and StandBy (small): one card at a time, answerable in place.
struct ReviewCardWidget: Widget {
    let kind = "ReviewCardWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ReviewProvider()) { entry in
            ReviewCardView(snapshot: entry.snapshot)
                .widgetURL(entry.snapshot.link)
                .containerBackground(for: .widget) { ReviewCardBackground() }
        }
        .configurationDisplayName("오늘 복습")
        .description("단어 카드를 넘기며 바로 복습해요.")
        .contentMarginsDisabled()
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

private struct ReviewCardBackground: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if reduceTransparency {
            WidgetPalette.background
        } else {
            ZStack {
                if #available(iOS 26.0, *) {
                    Color.clear.glassEffect(.regular, in: ContainerRelativeShape())
                } else {
                    ContainerRelativeShape().fill(.thinMaterial)
                }

                // Full-color widgets composite over a system surface. Give that surface
                // depth even when WidgetKit only supplies wallpaper glass in Clear mode.
                let dark = colorScheme == .dark
                let cool = Color(red: 0.44, green: 0.50, blue: 0.57)
                LinearGradient(colors: [.white.opacity(dark ? 0.15 : 0.30),
                                        cool.opacity(dark ? 0.23 : 0.12),
                                        cool.opacity(dark ? 0.15 : 0.28)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                ContainerRelativeShape().strokeBorder(
                    LinearGradient(colors: [.white.opacity(0.65), .clear, .white.opacity(0.27)],
                                   startPoint: .topLeading, endPoint: .bottomTrailing),
                    lineWidth: 1)
            }
        }
    }
}

/// Lock Screen: how many are left and the next word.
struct ReviewLockWidget: Widget {
    let kind = "ReviewLockWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: ReviewProvider()) { entry in
            ReviewLockView(snapshot: entry.snapshot)
                .widgetURL(entry.snapshot.link)
                .containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("남은 복습")
        .description("남은 복습 수와 다음 단어를 보여 줘요.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
    }
}
