import CoreText
import SwiftUI
import WidgetKit

/// Used only when the complete card cannot fit. A page turn never grades the card.
struct ReviewReadingView: View {
    let turn: WidgetTurn
    @Environment(\.widgetFamily) private var family
    @ScaledMetric(relativeTo: .footnote) private var preferredPointSize: CGFloat = 13
    @ScaledMetric(relativeTo: .caption) private var choiceBarHeight: CGFloat = 26

    private struct Block: Identifiable {
        let id: Int
        let bold: Bool
        let option: Int?
        var lines: ArraySlice<String>
        var slots: Int
    }

    private struct Page {
        let index: Int
        let count: Int
        let blocks: [Block]
    }

    var body: some View {
        GeometryReader { geometry in
            let choice = turn.phase == .choice
            let small = family == .systemSmall
            let choiceFooter = small ? min(max(36, choiceBarHeight), floor(geometry.size.height / 3))
                                     : min(choiceBarHeight, floor(geometry.size.height / 4))
            let preferredHeight = ceil(max(UIFont.systemFont(ofSize: preferredPointSize).lineHeight, preferredPointSize * 1.35))
            // Even at the largest text size, reserve a row for the word and for each answer.
            let lineHeight = choice ? max(1, min(preferredHeight, floor((geometry.size.height - choiceFooter) / 3))) : preferredHeight
            let pointSize = preferredPointSize * lineHeight / preferredHeight
            let markerWidth = ceil(pointSize * 1.5)
            let blocks = blocks(width: geometry.size.width, markerWidth: markerWidth, pointSize: pointSize)
            let lineCount = blocks.reduce(0) { $0 + $1.lines.count }
            let barHeight: CGFloat = choice ? choiceFooter : (CGFloat(lineCount) * lineHeight > geometry.size.height ? 24 : 0)
            let capacity = max(1, Int((geometry.size.height - barHeight) / lineHeight))
            let page = readingPage(blocks, capacity: capacity,
                                   optionWidth: geometry.size.width - markerWidth - 2, pointSize: pointSize)

            VStack(alignment: .leading, spacing: 0) {
                if turn.phase == .recall { Spacer(minLength: 0) }
                ForEach(page.blocks) { block in
                    if let option = block.option, small {
                        HStack(alignment: .top, spacing: 0) {
                            Image(systemName: choiceSymbol(option))
                                .font(.system(size: pointSize))
                                .frame(width: markerWidth, height: lineHeight)
                            textLines(block, height: lineHeight, pointSize: pointSize)
                        }
                        .frame(minHeight: CGFloat(block.slots) * lineHeight, alignment: .top)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(option + 1)번, \(turn.options[option])")
                    } else if let option = block.option {
                        Button(intent: ReviewActionIntent(turn, option == 0 ? .first : .second)) {
                            HStack(alignment: .top, spacing: 0) {
                                Text("\(option + 1).").bold()
                                    .frame(width: markerWidth, alignment: .center)
                                textLines(block, height: lineHeight, pointSize: pointSize)
                            }
                            .font(.system(size: pointSize))
                            .frame(maxWidth: .infinity, minHeight: CGFloat(block.slots) * lineHeight, alignment: .leading)
                            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6).inset(by: 1))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(option + 1)번, \(turn.options[option])")
                    } else {
                        textLines(block, height: lineHeight, pointSize: pointSize)
                            .frame(minHeight: CGFloat(block.slots) * lineHeight, alignment: .top)
                            .accessibilityElement(children: .combine)
                    }
                }
                Spacer(minLength: 0)
                if choice || page.count > 1 {
                    HStack(spacing: 4) {
                        if page.count > 1 {
                            if choice {
                                let next = (page.index + 1) % page.count
                                Button(intent: ReviewActionIntent(turn, .readPage, page: next)) {
                                    Group {
                                        if small {
                                            Label(next == 0 ? "처음 보기" : "더 읽기", systemImage: next == 0 ? "arrow.uturn.backward" : "chevron.right").labelStyle(.iconOnly)
                                        } else {
                                            Text(next == 0 ? "처음 보기" : "더 읽기")
                                        }
                                    }
                                        .font(.caption).lineLimit(1).minimumScaleFactor(0.6)
                                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .background(Color.primary.opacity(0.05), in: Capsule())
                            } else {
                                navigation(page)
                            }
                        }
                        if choice && small {
                            ForEach(turn.options.indices, id: \.self) { index in
                                choiceButton(index == 0 ? .first : .second, symbol: choiceSymbol(index), title: "\(index + 1)번, \(turn.options[index])")
                            }
                            choiceButton(.forgot, symbol: "questionmark", title: "잘 모르겠어요")
                        } else if choice {
                            Text("무점수")
                                .font(.caption2).foregroundStyle(.secondary)
                                .dynamicTypeSize(...DynamicTypeSize.large).fixedSize()
                            Button(intent: ReviewActionIntent(turn, .forgot)) {
                                Text(page.count > 1 ? "모름" : "잘 모르겠어요")
                                    .font(.caption).lineLimit(1).minimumScaleFactor(0.75)
                                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                                    .padding(.horizontal, 4)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).foregroundStyle(.secondary)
                            .accessibilityLabel("잘 모르겠어요")
                        }
                    }
                    .frame(height: barHeight)
                }
            }
        }
    }

    private func choiceSymbol(_ index: Int) -> String { index == 0 ? "1.circle" : "2.circle" }

    private func choiceButton(_ action: ReviewAction, symbol: String, title: String) -> some View {
        Button(intent: ReviewActionIntent(turn, action)) {
            Label(title, systemImage: symbol).labelStyle(.iconOnly)
                .font(.body.weight(.semibold))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func textLines(_ block: Block, height: CGFloat, pointSize: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(block.lines.indices, id: \.self) { index in
                Text(verbatim: block.lines[index].trimmingCharacters(in: .whitespacesAndNewlines))
                    .font(.system(size: pointSize, weight: block.bold ? .bold : .regular))
                    .lineLimit(1).minimumScaleFactor(0.95)
                    .frame(maxWidth: .infinity, alignment: turn.phase == .recall ? .center : .leading)
                    .frame(height: height)
            }
        }
    }

    private func navigation(_ page: Page) -> some View {
        HStack(spacing: 0) {
            pageButton(max(0, page.index - 1), valid: page.index > 0, forward: false)
            pageButton(min(page.count - 1, page.index + 1), valid: page.index + 1 < page.count, forward: true)
        }
        .background(Color.primary.opacity(0.05), in: Capsule())
        .overlay {
            Text("\(page.index + 1) / \(page.count)쪽").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                .lineLimit(1).minimumScaleFactor(0.7)
                .padding(.horizontal, 22).allowsHitTesting(false)
        }
    }

    private func pageButton(_ page: Int, valid: Bool, forward: Bool) -> some View {
        Button(intent: ReviewActionIntent(turn, .readPage, page: page)) {
            Image(systemName: forward ? "chevron.right" : "chevron.left")
                .font(.caption.bold()).padding(.horizontal, 8)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: forward ? .trailing : .leading)
                .contentShape(Rectangle())
        }
        // Keep a tap at either end inside the widget instead of opening its background URL.
        .buttonStyle(.plain).opacity(valid ? 1 : 0.25).accessibilityHidden(!valid)
        .accessibilityLabel(forward ? "다음 쪽" : "이전 쪽")
    }

    private func readingPage(_ blocks: [Block], capacity: Int, optionWidth: CGFloat, pointSize: CGFloat) -> Page {
        let lineCount = blocks.reduce(0) { $0 + $1.lines.count }
        if lineCount <= capacity { return Page(index: 0, count: 1, blocks: blocks) }

        if turn.phase == .choice && capacity >= blocks.count {
            // Keep the word and both answers in place. Give spare rows to the longest remaining text.
            var slots = Array(repeating: 1, count: blocks.count)
            for _ in blocks.count..<capacity {
                let longest = blocks.indices.max {
                    blocks[$0].lines.count * slots[$1] < blocks[$1].lines.count * slots[$0]
                }!
                slots[longest] += 1
            }
            let lastPages = blocks.indices.map { (blocks[$0].lines.count - 1) / slots[$0] }
            // Show the part that distinguishes two similar meanings before either is tapped.
            let options = turn.options
            let shared = options.count == 2 ? options[0].commonPrefix(with: options[1]).count : 0
            let overview = blocks.indices.map { index -> ArraySlice<String>? in
                let block = blocks[index]
                guard let option = block.option, shared > 0, block.lines.count > slots[index] else { return nil }
                let text = options[option]
                let difference = text.index(text.startIndex, offsetBy: shared)
                guard difference < text.endIndex else { return block.lines.suffix(slots[index]) }
                let wordEnd = text[difference...].drop(while: \.isWhitespace).firstIndex(where: \.isWhitespace) ?? text.endIndex
                let shown = block.lines.prefix(slots[index]).reduce(0) { $0 + $1.utf16.count }
                guard shown < wordEnd.utf16Offset(in: text) else { return nil }

                let wordStart = text[..<difference].lastIndex(where: \.isWhitespace).map { text.index(after: $0) } ?? text.startIndex
                let font = UIFont.systemFont(ofSize: pointSize)
                let prefix = String(text[wordStart..<difference]) as NSString
                let start = prefix.size(withAttributes: [.font: font]).width > optionWidth / 2 ? difference : wordStart
                return wrappedLines(String(text[start...]), width: optionWidth, font: font).prefix(slots[index])
            }
            let extraOverview = overview.contains { $0 != nil } ? 1 : 0
            let lastPage = (lastPages.max() ?? 0) + extraOverview
            let page = min(max(0, turn.readingPage), lastPage)
            let visible = blocks.indices.map { index in
                var block = blocks[index]
                block.slots = slots[index]
                if page == 0, let excerpt = overview[index] {
                    block.lines = excerpt
                } else {
                    let start = min(max(0, page - extraOverview), lastPages[index]) * block.slots
                    block.lines = block.lines.dropFirst(start).prefix(block.slots)
                }
                return block
            }
            return Page(index: page, count: lastPage + 1, blocks: visible)
        }

        // Reading a long word or explanation outside the choice screen.
        let lastPage = (lineCount - 1) / capacity
        let page = min(max(0, turn.readingPage), lastPage)
        let start = page * capacity
        var offset = 0
        var visible: [Block] = []
        for var block in blocks {
            let range = (start - offset..<start - offset + capacity).clamped(to: block.lines.indices)
            offset += block.lines.count
            if range.isEmpty { continue }
            block.lines = block.lines[range]
            block.slots = range.count
            visible.append(block)
        }
        return Page(index: page, count: lastPage + 1, blocks: visible)
    }

    private func wrappedLines(_ text: String, width: CGFloat, font: UIFont) -> [String] {
        let string = text as NSString
        let typesetter = CTTypesetterCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
        var start = 0
        var lines: [String] = []
        while start < string.length {
            let length = CTTypesetterSuggestLineBreak(typesetter, start, Double(max(1, width)))
            let count = length > 0 ? length : string.rangeOfComposedCharacterSequence(at: start).length
            lines.append(string.substring(with: NSRange(location: start, length: count)))
            start += count
        }
        return lines
    }

    private func blocks(width: CGFloat, markerWidth: CGFloat, pointSize: CGFloat) -> [Block] {
        var result: [Block] = []
        func append(_ text: String, bold: Bool = false, option: Int? = nil) {
            let font = UIFont.systemFont(ofSize: pointSize, weight: bold ? .bold : .regular)
            let lines = wrappedLines(text, width: width - (option == nil ? 0 : markerWidth) - 2, font: font)
            if !lines.isEmpty {
                result.append(Block(id: result.count, bold: bold, option: option, lines: lines[...], slots: lines.count))
            }
        }
        append(turn.phase == .choice || turn.phase == .recall ? turn.question : turn.prompt.word, bold: true)
        switch turn.phase {
        case .choice:
            for (index, option) in turn.options.enumerated() { append(option, option: index) }
        case .compare, .study:
            if let lemma = turn.prompt.lemma, !lemma.isEmpty { append("→ \(lemma)") }
            append(turn.prompt.definition)
        case .recall: break
        }
        return result
    }
}
