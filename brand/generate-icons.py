"""Package the IceRoot crystal-and-roots symbol as Tauri app icons.

The source artwork is public/brand/iceroot_symbol_source.png. Alpha trimming
removes the artwork's faint construction guides; the symbol is centered, then
placed on a navy tile in the IceRoot brand colors. No logo geometry or colors
are redrawn.
"""

from pathlib import Path
import subprocess
import shutil
import tempfile
import math


brand = Path(__file__).resolve().parent
icons = brand.parent / "src-tauri" / "icons"
icons.mkdir(parents=True, exist_ok=True)
source = icons / "icon.png"
artwork = brand.parent / "public" / "brand" / "iceroot_symbol_source.png"
symbol = brand.parent / "public" / "brand" / "iceroot-symbol.png"

# Find the actual opaque artwork rather than the transparent construction area.
# The source symbol has very faint guide pixels below 25% alpha. Preserve the
# remaining alpha and original RGB values, including the facets and blue roots.
crop = subprocess.check_output(
    ["magick", str(artwork), "-alpha", "extract", "-threshold", "25%",
     "-trim", "-format", "%wx%h%X%Y", "info:"], text=True,
).strip()
dimensions = crop.split("+", 1)[0]
width, height = (int(value) for value in dimensions.split("x"))
canvas = math.ceil(max(width, height) / 0.82 / 2) * 2
subprocess.run(
    ["magick", str(artwork), "-crop", crop, "+repage", "-channel", "A",
     "-fx", "u < 0.25 ? 0 : u", "+channel", "-background", "none",
     "-gravity", "center", "-extent", f"{canvas}x{canvas}",
     "-depth", "8", "-define", "png:color-type=6", str(symbol)],
    check=True,
)

# A dark, softly rounded native app tile, with the symbol centered inside.
with tempfile.TemporaryDirectory() as temp_dir:
    temp = Path(temp_dir)
    tile = temp / "tile.png"
    mask = temp / "mask.png"
    mark = temp / "mark.png"
    subprocess.run(
        ["magick", "-size", "1024x1024", "xc:none", "-fill", "white",
         "-draw", "roundrectangle 20,20 1004,1004 210,210", str(mask)],
        check=True,
    )
    subprocess.run(
        ["magick", "-size", "1024x1024", "radial-gradient:#123b4d-#06131d",
         str(mask), "-alpha", "off", "-compose", "CopyOpacity", "-composite",
         "-fill", "none", "-stroke", "#326276", "-strokewidth", "2",
         "-draw", "roundrectangle 21,21 1003,1003 209,209", str(tile)],
        check=True,
    )
    subprocess.run(
        ["magick", str(symbol), "-filter", "Lanczos", "-resize", "780x780", str(mark)],
        check=True,
    )
    subprocess.run(
        ["magick", str(tile), str(mark), "-gravity", "center", "-compose",
         "over", "-composite", "-depth", "8", "-define", "png:color-type=6", str(source)],
        check=True,
    )

iconset = icons / "icon.iconset"
iconset.mkdir(exist_ok=True)
for size in (16, 32, 128, 256, 512):
    for scale in (1, 2):
        pixels = size * scale
        name = f"icon_{size}x{size}{'@2x' if scale == 2 else ''}.png"
        subprocess.run(["magick", str(source), "-resize", f"{pixels}x{pixels}",
                        "-depth", "8", "-define", "png:color-type=6", str(iconset / name)], check=True)

for name, pixels in (("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256)):
    subprocess.run(["magick", str(source), "-resize", f"{pixels}x{pixels}",
                    "-depth", "8", "-define", "png:color-type=6", str(icons / name)], check=True)

subprocess.run(["iconutil", "-c", "icns", "-o", str(icons / "icon.icns"), str(iconset)], check=True)
shutil.rmtree(iconset)
subprocess.run(
    ["magick", str(source), "-define", "icon:auto-resize=256,128,64,48,32,16", str(icons / "icon.ico")],
    check=True,
)
