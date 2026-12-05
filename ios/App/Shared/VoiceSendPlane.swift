import SwiftUI

/// The widget host advances a clock Text even while the app and extension are
/// suspended. Its fractional-second digit selects one of ten paper-plane glyphs.
struct VoiceSendPlane: View {
    var inApp = false
    @Environment(\.self) private var environment

    private var animates: Bool {
        if #available(iOS 16, *), environment.isLuminanceReduced { return false }
        return !environment.accessibilityReduceMotion
    }

    private static let clock = Date.VerbatimFormatStyle(
        format: "\(secondFraction: .fractional(1))",
        locale: Locale(identifier: "en_US_POSIX"), timeZone: TimeZone(secondsFromGMT: 0)!,
        calendar: Calendar(identifier: .gregorian)
    )

    var body: some View {
        GeometryReader { proxy in
            let size = min(proxy.size.width, proxy.size.height)
            Group {
                if animates {
                    if inApp {
                        TimelineView(.periodic(from: .now, by: 0.1)) { time in
                            frame(Text(verbatim: Self.clock.format(time.date)), size: size)
                        }
                    } else if #available(iOS 18.0, *) {
                        frame(Text(.currentDate, format: Self.clock), size: size)
                    } else {
                        still
                    }
                } else {
                    still
                }
            }
            .frame(width: size, height: size)
            .position(x: proxy.size.width / 2, y: proxy.size.height / 2)
        }
        .aspectRatio(1, contentMode: .fit)
        .environment(\.layoutDirection, .leftToRight)
    }

    private var still: some View {
        Image(systemName: "paperplane.fill").resizable().scaledToFit().padding(4)
    }

    private func frame(_ text: Text, size: CGFloat) -> some View {
        text.font(.custom("OrangeDustSendFlight", fixedSize: size))
            .lineLimit(1).multilineTextAlignment(.center)
            .frame(width: size, height: size)
            .clipped()
            .mask(LinearGradient(stops: [
                .init(color: .clear, location: 0),
                .init(color: .white.opacity(0.4), location: 0.22),
                .init(color: .white, location: 0.40),
                .init(color: .white, location: 0.73),
                .init(color: .clear, location: 1),
            ], startPoint: .bottomLeading, endPoint: .topTrailing))
    }
}
