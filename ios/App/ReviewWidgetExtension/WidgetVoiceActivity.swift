import ActivityKit
import SwiftUI
import WidgetKit

@available(iOS 18.0, *)
struct WidgetVoiceActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WidgetVoiceAttributes.self) { context in
            // iPhones without a Dynamic Island also use this view for the system banner.
            HStack(spacing: 8) {
                islandIcon(context)
                    .foregroundStyle(WidgetPalette.orange)
                    .accessibilityHidden(true)
                Text(verbatim: context.isStale ? "시간 만료" : compactLabel(context.state))
                    .font(.subheadline.weight(.semibold)).lineLimit(1)
                    .accessibilityLabel(Text(verbatim: "\(context.state.word ?? context.attributes.word), \(status(context))"))
                if !context.isStale && context.state.phase?.canSend == true {
                    Spacer(minLength: 0)
                    sendControl(context)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14).padding(.vertical, 4)
            .activityBackgroundTint(WidgetPalette.background)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    islandIcon(context).accessibilityHidden(!submitted(context))
                }
                DynamicIslandExpandedRegion(.trailing) {
                    islandStatus(context)
                }
            } compactLeading: {
                islandIcon(context).accessibilityHidden(!submitted(context))
            } compactTrailing: {
                islandStatus(context)
            } minimal: {
                islandIcon(context)
                    .accessibilityLabel(Text(verbatim: "\((context.state.word ?? context.attributes.word)), \(status(context))"))
            }
            .contentMargins(.vertical, 2, for: .expanded)
            .keylineTint(WidgetPalette.orange)
        }
    }

    private func submitted(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> Bool {
        !context.isStale && context.state.phase?.isSubmitting == true
    }

    private func status(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> String {
        context.isStale ? "시간이 지났어요. 위젯에서 다시 말해 주세요." : context.state.status
    }

    @ViewBuilder
    private func islandStatus(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> some View {
        if !submitted(context) {
            Text(verbatim: context.isStale ? "시간 만료" : compactLabel(context.state))
                .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                .accessibilityLabel(Text(verbatim: "\((context.state.word ?? context.attributes.word)), \(status(context))"))
        }
    }

    private func compactLabel(_ state: WidgetVoiceAttributes.ContentState) -> String {
        switch state.phase {
        case .preparing: return "준비 중"
        case .listening: return "녹음 중"
        case .speaking: return "말소리"
        case .finishing: return "녹음 마침"
        case .readyToSend: return "녹음 완료"
        default: return state.status
        }
    }

    private func activityIcon(_ state: WidgetVoiceAttributes.ContentState) -> Image {
        Image(systemName: state.phase == .readyToSend ? "checkmark.circle" : (state.phase?.symbol ?? "mic.fill"))
    }

    @ViewBuilder
    private func islandIcon(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> some View {
        if submitted(context) {
            VoiceSendPlane()
                .frame(width: 24, height: 24)
                .foregroundStyle(WidgetPalette.orange)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "\((context.state.word ?? context.attributes.word)), \(status(context))"))
        } else {
            activityIcon(context.state).foregroundStyle(WidgetPalette.orange)
        }
    }

    private func sendControl(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> some View {
        let attributes = context.attributes
        return Button(intent: WidgetRecordIntent(reviewID: context.state.reviewID ?? attributes.reviewID, token: context.state.token ?? attributes.token,
                                                 stopOnly: true, attemptID: context.state.attemptID ?? attributes.attemptID)) {
            Label("음성 보내기", systemImage: "paperplane.fill")
                .labelStyle(.iconOnly).font(.body.weight(.semibold))
                .frame(width: 44, height: 44)
                .background(WidgetPalette.orange.opacity(0.24), in: Circle())
        }
        .buttonStyle(.plain)
    }
}
