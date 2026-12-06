"""Build .github/assets/SoundDesigner-github-banner.png: the Amaterasu banner layout (wordmark, tagline,
pills, lit hero with contour echoes) carrying SoundDesigner's own artwork, which is read
from SoundDesigner-signal-banner.svg so both banners share one source of truth."""
from pathlib import Path
import hashlib
import json
import math
import os
import subprocess
import sys
import xml.etree.ElementTree as ET

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / '.github/assets'
SVG_NS = 'http://www.w3.org/2000/svg'
ET.register_namespace('', SVG_NS)
SOURCE = ET.parse(ASSETS / 'SoundDesigner-signal-banner.svg').getroot()
FONTS = Path(sys.argv[1] if len(sys.argv) > 1 else 'C:/Users/Zan-getsu/.agents/skills/canvas-design/canvas-fonts')
# shortcut: Sharp is not a repo dependency; point SHARP_PATH at any installed copy.
SHARP = os.environ.get('SHARP_PATH', 'C:/Users/Zan-getsu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/sharp')
W, H = 1600, 600


def source(selector):
    found = SOURCE.find(f".//{{{SVG_NS}}}{selector}")
    assert found is not None, selector
    return ET.tostring(found, encoding='unicode')


def defs_entry(element_id):
    return source(f"*[@id='{element_id}']")


def lettering(value, font_file, x, y, cap, color):
    """Outline text with fontTools; returns markup and width. Glyph space: cap top at y, baseline at y + cap."""
    font = TTFont(FONTS / font_file)
    glyphs, cmap = font.getGlyphSet(), font.getBestCmap()
    scale = cap / font['OS/2'].sCapHeight
    pen_x, parts = 0.0, []
    for ch in value:
        name = cmap[ord(ch)]
        pen = SVGPathPen(glyphs)
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, x + pen_x, y + cap)))
        if pen.getCommands():
            parts.append(pen.getCommands())
        pen_x += glyphs[name].width * scale
    return f'<path fill="{color}" d="{" ".join(parts)}"/>', pen_x


# A sound-design clip: a light tap, a whoosh rising into the main impact, then fading aftershocks.
EVENTS = ((.05, .34, 9), (.24, 1.0, 5.5), (.47, .6, 7), (.65, .42, 9), (.81, .26, 11))


def level(u):
    value = .05 + (.45 * ((u - .13) / .11) ** 2 if .13 <= u < .24 else 0)
    for at, peak, decay in EVENTS:
        if at - .012 <= u < at:
            value += peak * (u - at + .012) / .012
        elif u >= at:
            value += peak * math.exp(-(u - at) * decay)
    return min(value, 1.0)


def grain(i):
    return (math.sin(i * 12.9898) * 43758.5453) % 1  # fixed per-bar variation, like a recording


def outline(x0, cy, length, amp, pad=6, steps=300):
    top = [f'{x0 + u * length:.1f} {cy - amp * level(u) - pad:.1f}' for u in (i / steps for i in range(steps + 1))]
    bottom = [f'{x0 + u * length:.1f} {cy + amp * level(u) + pad:.1f}' for u in (i / steps for i in range(steps + 1))]
    return 'M' + ' L'.join(top + bottom[::-1]) + ' Z'


def compose():
    # Hero: one recorded-sounding hit, lit like a physical object; its tail runs off the right edge.
    hero_x, hero_cy, hero_len, hero_amp = 968, 300, 690, 218
    hero = outline(hero_x, hero_cy, hero_len, hero_amp)
    sel_x, sel_w = hero_x + .225 * hero_len, .14 * hero_len
    bars, picked = [], []
    for i, x in enumerate(range(hero_x, W, 5)):
        h = hero_amp * level((x - hero_x) / hero_len) * (.55 + .45 * grain(i))
        (picked if sel_x <= x < sel_x + sel_w else bars).append(f'M{x + 1.5} {hero_cy - h:.1f}V{hero_cy + h:.1f}')
    # Echoes: the same envelope offset outward, as the Amaterasu flame echoes its own outline.
    rings = []
    for i in range(7, 0, -1):
        width = 2 * 17 * i
        shade = round(255 * max(.12, .62 - i * .07))
        rings.append(f'<path d="{hero}" stroke="rgb({shade},{shade},{shade})" stroke-width="{width + 2.2}"/><path d="{hero}" stroke="#000" stroke-width="{width}"/>')
    defs = f'''<defs>
{defs_entry('type-aperture')}{defs_entry('sound-only')}{defs_entry('signal-color')}
<linearGradient id="ground" x1="0" y1="0" x2="{W}" y2="{H}" gradientUnits="userSpaceOnUse"><stop stop-color="#0B0D11"/><stop offset=".55" stop-color="#07080B"/><stop offset="1" stop-color="#0A0C10"/></linearGradient>
<linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#FFFFFF" stop-opacity="0"/><stop offset=".5" stop-color="#FFFFFF" stop-opacity=".07"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></linearGradient>
<linearGradient id="hero-lit" x1="{hero_x}" y1="{hero_cy - hero_amp}" x2="{hero_x + 520}" y2="{hero_cy + hero_amp}" gradientUnits="userSpaceOnUse"><stop stop-color="#FFFFFF"/><stop offset=".4" stop-color="#E8ECF2"/><stop offset="1" stop-color="#8E9AAB"/></linearGradient>
<linearGradient id="frame" x1="0" y1="0" x2="0" y2="{H}" gradientUnits="userSpaceOnUse"><stop stop-color="#FFFFFF" stop-opacity=".14"/><stop offset="1" stop-color="#FFFFFF" stop-opacity=".04"/></linearGradient>
<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="22"/></filter>
<linearGradient id="picked" x1="0" y1="{hero_cy - hero_amp}" x2="0" y2="{hero_cy + hero_amp}" gradientUnits="userSpaceOnUse"><stop stop-color="#D7E8FF"/><stop offset="1" stop-color="#7FB2F5"/></linearGradient>
<mask id="echoes" maskUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}"><g fill="none" stroke-linejoin="round">{"".join(rings)}</g><path d="{hero}" fill="#000"/></mask>
<clipPath id="corners"><rect width="{W}" height="{H}" rx="28"/></clipPath>
</defs>'''
    art = [
        f'<rect width="{W}" height="{H}" fill="url(#ground)"/>',
        # The diagonal light beam from the Amaterasu banner, falling between copy and hero.
        f'<g transform="rotate(64 860 300)"><rect x="-200" y="150" width="2000" height="230" fill="url(#beam)"/></g>',
        f'<rect width="{W}" height="{H}" fill="#C9D3E0" mask="url(#echoes)"/>',
        f'<path d="{hero}" transform="translate(0 14)" fill="#000" opacity=".6" filter="url(#soft)"/>',
        # The one use of signal blue outside the wordmark: a selected moment, as made in the panel.
        f'<rect x="{sel_x:.1f}" y="54" width="{sel_w:.1f}" height="492" fill="#3987EF" opacity=".07"/>',
        # Bars like the waveform set into "Sound", lit like a physical object.
        f'<path d="{"".join(bars)}" stroke="url(#hero-lit)" stroke-width="3" stroke-linecap="round"/>',
        f'<path d="{"".join(picked)}" stroke="url(#picked)" stroke-width="3" stroke-linecap="round"/>',
        f'<path d="M{sel_x:.1f} 54V546M{sel_x + sel_w:.1f} 54V546" stroke="#5AA8FF" stroke-opacity=".85" stroke-width="1.25"/>',
        f'<rect x="{sel_x - 4:.1f}" y="46" width="8" height="20" rx="4" fill="#5AA8FF"/><rect x="{sel_x + sel_w - 4:.1f}" y="46" width="8" height="20" rx="4" fill="#5AA8FF"/>',
    ]
    # Wordmark with the waveform inside "Sound", reused verbatim (source spans x 80..1718, y 176..426).
    k = 724 / 1638
    mark_x, mark_y = 104, 164
    art.append(f'<g transform="translate({mark_x - 80 * k:.3f} {mark_y - 176 * k:.3f}) scale({k:.5f})">'
               f'{source("g[@aria-label=" + chr(39) + "SoundDesigner" + chr(39) + "]")}'
               f'{source("g[@clip-path=" + chr(39) + "url(#type-aperture)" + chr(39) + "]")}</g>'.replace("#fffee5", "#F3F5F8"))
    # Tagline outlines from the current banner (cap 21.6 at x 84, y 475), lifted to Amaterasu's scale.
    t = 1.2
    tagline = source("g[@aria-label='Find it. Shape it. Drop it into the edit.']").replace("#c0cad7", "#D3D8E0")
    art.append(f'<g transform="translate({106 - 84 * t:.2f} {322 - 475 * t:.2f}) scale({t})">{tagline}</g>')
    # Plain pills, as on the Amaterasu banner: the three supported hosts.
    chip_x, chip_y, chip_h = 104, 388, 40
    for name in ('Premiere Pro', 'After Effects', 'DaVinci Resolve Studio'):
        text, text_w = lettering(name, 'InstrumentSans-Bold.ttf', 0, 0, 12.2, '#E2E6EC')
        chip_w = text_w + 40
        art.append(f'<rect x="{chip_x}" y="{chip_y}" width="{chip_w:.1f}" height="{chip_h}" rx="{chip_h / 2}" fill="#171A20" stroke="#FFFFFF" stroke-opacity=".06"/>')
        art.append(f'<g transform="translate({chip_x + 20} {chip_y + 14})">{text}</g>')
        chip_x += chip_w + 12
    assert chip_x < 860, 'pills must stay clear of the hero'
    art.append(f'<rect x=".5" y=".5" width="{W - 1}" height="{H - 1}" rx="27.5" fill="none" stroke="url(#frame)"/>')

    doc = (f'<svg xmlns="{SVG_NS}" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-labelledby="title description">'
           '<title id="title">SoundDesigner - Find it. Shape it. Drop it into the edit.</title>'
           '<desc id="description">The white SoundDesigner wordmark beside a lit sound-design waveform with a blue selected moment and outward contour echoes; '
           'pills name Adobe Premiere Pro, Adobe After Effects and DaVinci Resolve Studio. All lettering is outlined.</desc>'
           f'{defs}<g clip-path="url(#corners)">{"".join(art)}</g></svg>')
    ET.fromstring(doc)
    assert '<text' not in doc and '<image' not in doc
    svg = ASSETS / 'SoundDesigner-github-banner.svg'
    svg.write_text(doc, encoding='utf-8')
    png = ASSETS / 'SoundDesigner-github-banner.png'
    render = ("const sharp=require(process.argv[1]);"
              "sharp(process.argv[2],{density:144}).resize(3200,1200).ensureAlpha().png().toFile(process.argv[3]).then(()=>console.log('rendered'));")
    subprocess.run(['node', '-e', render, SHARP, str(svg), str(png)], check=True)
    from PIL import Image
    image = Image.open(png)
    assert image.size == (3200, 1200)
    assert all(image.getpixel(p)[3] == 0 for p in ((0, 0), (3199, 0), (0, 1199), (3199, 1199))), 'corners must be transparent'
    assert image.getpixel((1600, 600))[3] == 255
    print(json.dumps({'png': str(png.relative_to(ROOT)), 'sha256': hashlib.sha256(png.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    compose()
