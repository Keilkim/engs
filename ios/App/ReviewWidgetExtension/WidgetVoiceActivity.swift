import ActivityKit
import SwiftUI
import WidgetKit

@available(iOS 18.0, *)
struct WidgetVoiceActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WidgetVoiceAttributes.self) { context in
            HStack(spacing: 12) {
                activityIcon(context.state)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(WidgetPalette.orange)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: context.attributes.word).font(.headline).lineLimit(2)
                    Text(verbatim: status(context)).font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                if !context.isStale, context.state.phase?.canSend == true {
                    Spacer(minLength: 0)
                    sendButton(context.attributes)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .activityBackgroundTint(WidgetPalette.background)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    activityIcon(context.state).foregroundStyle(WidgetPalette.orange).accessibilityHidden(true)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(verbatim: context.attributes.word).font(.headline).lineLimit(2)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack {
                        Text(verbatim: status(context)).font(.subheadline)
                        if !context.isStale, context.state.phase?.canSend == true {
                            Spacer(minLength: 4)
                            sendButton(context.attributes)
                        }
                    }
                }
            } compactLeading: {
                activityIcon(context.state).foregroundStyle(WidgetPalette.orange).accessibilityHidden(true)
            } compactTrailing: {
                Text(verbatim: context.isStale ? "시간 만료" : compactLabel(context.state))
                    .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                    .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(status(context))"))
            } minimal: {
                activityIcon(context.state).foregroundStyle(WidgetPalette.orange)
                    .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(status(context))"))
            }
            .keylineTint(WidgetPalette.orange)
        }
    }

    private func status(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> String {
        context.isStale ? "시간이 지났어요. 위젯에서 다시 말해 주세요." : context.state.status
    }

    private func compactLabel(_ state: WidgetVoiceAttributes.ContentState) -> String {
        switch state.phase {
        case .preparing: return "준비 중"
        case .listening: return "녹음 중"
        case .speaking: return "말소리"
        case .finishing: return "녹음 마침"
        case .readyToSend: return "녹음 완료"
        case .grading: return "채점 중"
        default: return state.status
        }
    }

    private func activityIcon(_ state: WidgetVoiceAttributes.ContentState) -> Image {
        Image(systemName: state.phase?.symbol ?? "mic.fill")
    }

    private func sendButton(_ attributes: WidgetVoiceAttributes) -> some View {
        Button(intent: WidgetRecordIntent(reviewID: attributes.reviewID, token: attributes.token, stopOnly: true,
                                           attemptID: attributes.attemptID)) {
            Label("음성 보내기", systemImage: "paperplane.fill")
                .font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(WidgetPalette.orange.opacity(0.24), in: Capsule())
        }
        .buttonStyle(.plain)
    }
}
