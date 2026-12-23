"""Rewrites worker/src/card-font.bin, the letters that worker/src/card.js draws preview pictures with.

    pip install pillow fonttools brotli
    python worker/card_font.py

The file is deflated: a length (4 bytes, little endian), JSON, then the letters, one byte
per pixel with a value from 0 to 15. The fonts are the site's own, under the SIL Open Font License.
"""
import io
import json
import os
import struct
import zlib

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, "public", "brand", "fonts")
ASCII = "".join(map(chr, range(33, 127))) + "\u00b7\u00d7"
FACES = {  # name: (file, weight, size, letters)
    "title": ("space-grotesk-v22.woff2", 700, 104, ASCII),
    "brand": ("space-grotesk-v22.woff2", 700, 40, "Nulcine"),
    "text": ("inter-v21.woff2", 600, 42, ASCII),
    "small": ("inter-v21.woff2", 500, 30, ASCII),
}


def main():
    faces, pixels = {}, bytearray()
    for name, (file, weight, size, letters) in FACES.items():
        plain = io.BytesIO()
        font = TTFont(os.path.join(FONTS, file))
        font.flavor = None
        font.save(plain)
        plain.seek(0)
        font = ImageFont.truetype(plain, size)
        font.set_variation_by_axes([weight])
        glyphs = {" ": [0, 0, 0, 0, round(font.getlength(" ")), 0]}
        for letter in sorted(set(letters)):
            left, top, right, bottom = font.getbbox(letter, anchor="ls")
            image = Image.new("L", (right - left, bottom - top))
            ImageDraw.Draw(image).text((-left, -top), letter, font=font, fill=255, anchor="ls")
            # left and top are measured from the start of the letter on its base line
            glyphs[letter] = [left, top, image.width, image.height, round(font.getlength(letter)), len(pixels)]
            pixels += bytes((p + 8) // 17 for p in image.tobytes())
        faces[name] = glyphs
    head = json.dumps(faces, separators=(",", ":")).encode()
    data = zlib.compress(struct.pack("<I", len(head)) + head + bytes(pixels), 9)
    with open(os.path.join(HERE, "src", "card-font.bin"), "wb") as f:
        f.write(data)
    print("%d bytes" % len(data))


if __name__ == "__main__":
    main()
