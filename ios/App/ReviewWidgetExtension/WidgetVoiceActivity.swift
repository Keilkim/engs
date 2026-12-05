import ActivityKit
import SwiftUI
import WidgetKit

@available(iOS 18.0, *)
struct WidgetVoiceActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WidgetVoiceAttributes.self) { context in
            HStack(spacing: 12) {
                activityIcon(context.state.status)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(WidgetPalette.orange)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: context.attributes.word).font(.headline).lineLimit(2)
                    Text(verbatim: context.state.status).font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                if context.state.status == "듣고 있어요" {
                    Spacer(minLength: 0)
                    stopButton(context.attributes)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .activityBackgroundTint(WidgetPalette.background)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    activityIcon(context.state.status).foregroundStyle(WidgetPalette.orange).accessibilityHidden(true)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(verbatim: context.attributes.word).font(.headline).lineLimit(2)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if context.state.status == "듣고 있어요" { stopButton(context.attributes) }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(verbatim: context.state.status).font(.subheadline)
                }
            } compactLeading: {
                activityIcon(context.state.status).foregroundStyle(WidgetPalette.orange).accessibilityHidden(true)
            } compactTrailing: {
                Text(verbatim: compactLabel(context.state.status))
                    .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.65)
                    .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(context.state.status)"))
            } minimal: {
                activityIcon(context.state.status).foregroundStyle(WidgetPalette.orange)
                    .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(context.state.status)"))
            }
            .keylineTint(WidgetPalette.orange)
        }
    }

    private func compactLabel(_ status: String) -> String {
        switch status {
        case "마이크 준비 중": return "준비 중"
        case "듣고 있어요": return "녹음 중"
        default: return status
        }
    }

    private func activityIcon(_ status: String) -> Image {
        switch status {
        case "마이크 준비 중": return Image(systemName: "mic.fill")
        case "듣고 있어요": return Image(systemName: "waveform")
        default: return Image(systemName: "ellipsis")
        }
    }

    private func stopButton(_ attributes: WidgetVoiceAttributes) -> some View {
        Button(intent: WidgetRecordIntent(reviewID: attributes.reviewID, token: attributes.token, stopOnly: true)) {
            Image(systemName: "stop.fill")
                .foregroundStyle(WidgetPalette.orange)
                .frame(width: 44, height: 44)
                .background(WidgetPalette.orange.opacity(0.16), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("녹음 끝내기")
    }
}
