"""Build the widget's ten paper-plane frames with fontTools."""
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

# One original folded-plane silhouette. Coordinates increase to the right and up.
OUTLINE = [(0.02, 0.58), (0.96, 0.96), (0.66, 0.02), (0.45, 0.37),
           (0.78, 0.76), (0.37, 0.44)]


def plane(frame):
    travel = (frame / 9) ** 2
    arrival = min(1, frame / 2)
    side = 230 + 345 * arrival * arrival * (3 - 2 * arrival)
    cx = 210 + 35 * arrival + 930 * travel
    cy = 233 + 37 * arrival + 835 * travel
    vertices = [(round(cx + (x - 0.5) * side), round(cy + (y - 0.5) * side))
                for x, y in OUTLINE]
    pen = TTGlyphPen(None)
    pen.moveTo(vertices[0])
    for vertex in vertices[1:]:
        pen.lineTo(vertex)
    pen.closePath()
    return pen.glyph()


frames = [f"flight{i}" for i in range(10)]
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder([".notdef", *frames])
font.setupCharacterMap({ord(str(i)): name for i, name in enumerate(frames)})
glyphs = {".notdef": TTGlyphPen(None).glyph()}
glyphs.update({name: plane(i) for i, name in enumerate(frames)})
font.setupGlyf(glyphs)
font.setupHorizontalMetrics({name: (1000, getattr(glyph, "xMin", 0)) for name, glyph in glyphs.items()})
font.setupHorizontalHeader(ascent=1000, descent=0)
font.setupNameTable({"familyName": "Orange Dust Send Flight", "styleName": "Regular",
                     "psName": "OrangeDustSendFlight", "uniqueFontIdentifier": "OrangeDustSendFlight-v1",
                     "fullName": "Orange Dust Send Flight"})
font.setupOS2(sTypoAscender=1000, sTypoDescender=0, usWinAscent=1000, usWinDescent=0)
font.setupPost()
font.setupMaxp()
# Keep identical outlines byte-for-byte reproducible.
font.font.recalcTimestamp = False
font.font["head"].created = font.font["head"].modified = 3818448000
font.save(Path(__file__).resolve().parents[1] / "App/Shared/VoiceSendFrames.ttf")
