import ActivityKit
import SwiftUI
import WidgetKit

@available(iOS 18.0, *)
struct WidgetVoiceActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WidgetVoiceAttributes.self) { context in
            HStack(spacing: 12) {
                if !submitted(context) {
                    activityIcon(context.state)
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(WidgetPalette.orange)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: context.attributes.word).font(.headline).lineLimit(2)
                    if !submitted(context) {
                        Text(verbatim: status(context)).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                if hasSendControl(context) {
                    Spacer(minLength: 0)
                    sendControl(context)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .activityBackgroundTint(WidgetPalette.background)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    if !submitted(context) {
                        activityIcon(context.state).foregroundStyle(WidgetPalette.orange).accessibilityHidden(true)
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(verbatim: context.attributes.word).font(.headline).lineLimit(2)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack {
                        if !submitted(context) { Text(verbatim: status(context)).font(.subheadline) }
                        if hasSendControl(context) {
                            Spacer(minLength: 4)
                            sendControl(context)
                        }
                    }
                }
            } compactLeading: {
                islandIcon(context).accessibilityHidden(!submitted(context))
            } compactTrailing: {
                if !submitted(context) {
                    Text(verbatim: context.isStale ? "시간 만료" : compactLabel(context.state))
                        .font(.caption2.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                        .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(status(context))"))
                }
            } minimal: {
                islandIcon(context)
                    .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(status(context))"))
            }
            .keylineTint(WidgetPalette.orange)
        }
    }

    private func submitted(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> Bool {
        !context.isStale && context.state.phase?.isSubmitting == true
    }

    private func hasSendControl(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> Bool {
        !context.isStale && (context.state.phase?.canSend == true || submitted(context))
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
                .accessibilityLabel(Text(verbatim: "\(context.attributes.word), \(status(context))"))
        } else {
            activityIcon(context.state).foregroundStyle(WidgetPalette.orange)
        }
    }

    private func sendControl(_ context: ActivityViewContext<WidgetVoiceAttributes>) -> some View {
        let attributes = context.attributes
        let flying = submitted(context)
        // Preserve the previous send button's size and location while its label flies.
        return ZStack {
            Label("음성 보내기", systemImage: "paperplane.fill")
                .font(.subheadline.weight(.semibold)).padding(.horizontal, 12)
                .frame(minHeight: 44).hidden().accessibilityHidden(true)
            if flying {
                VoiceSendPlane()
                    .font(.title3.weight(.semibold)).frame(width: 28, height: 28).foregroundStyle(WidgetPalette.orange)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: status(context)))
            } else {
                Button(intent: WidgetRecordIntent(reviewID: attributes.reviewID, token: attributes.token,
                                                 stopOnly: true, attemptID: attributes.attemptID)) {
                    Label("음성 보내기", systemImage: "paperplane.fill")
                        .font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                        .padding(.horizontal, 12).frame(minHeight: 44)
                        .background(WidgetPalette.orange.opacity(0.24), in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }
}
