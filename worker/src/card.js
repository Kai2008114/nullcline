// The picture that a link to /entry/<id> shows in chats and on social sites, as a PNG: those
// sites do not take SVG. It is drawn here, because a Worker has no canvas. The letters come from
// card-font.bin, which worker/card_font.py writes.

import FONT from "./card-font.bin";

const WIDTH = 1200, HEIGHT = 630, LEFT = 72;
const LEVELS = 16; // of each ink, from the background to the full colour
const PAGE = [0x0b, 0x25, 0x45];
const INKS = { white: [255, 255, 255], soft: [0xb4, 0xc3, 0xd9], blue: [0x60, 0xa5, 0xfa] }; // the dark colours of style.css

const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

let font; // { faces, pixels }
async function loadFont() {
  if (font) return font;
  const raw = await through(FONT, new DecompressionStream("deflate"));
  const start = 4 + new DataView(raw.buffer).getUint32(0, true);
  font = { faces: JSON.parse(new TextDecoder().decode(raw.subarray(4, start))), pixels: raw.subarray(start) };
  return font;
}

const width = (glyphs, text) => [...text].reduce((n, c) => n + (glyphs[c] ?? glyphs["?"])[4], 0);

// Draws one line on its base line. What does not fit is cut off and ends in "...".
function line(image, { faces, pixels }, face, ink, text, y, x = LEFT) {
  const glyphs = faces[face], first = Object.keys(INKS).indexOf(ink) * LEVELS;
  if (width(glyphs, text) > WIDTH - LEFT - x) {
    while (width(glyphs, `${text}...`) > WIDTH - LEFT - x) text = text.slice(0, -1);
    text += "...";
  }
  for (const c of text) {
    const [left, top, w, h, advance, at] = glyphs[c] ?? glyphs["?"];
    for (let row = 0; row < h; row++) {
      const to = (y + top + row) * WIDTH + x + left;
      for (let i = 0; i < w; i++) {
        const level = pixels[at + row * w + i];
        if (level) image[to + i] = first + level;
      }
    }
    x += advance;
  }
}

function wrap(glyphs, text) {
  const lines = [];
  for (const word of text.split(" ")) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && width(glyphs, longer) <= WIDTH - 2 * LEFT) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function chunk(type, data) {
  const out = new Uint8Array(data.length + 12), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  let crc = -1;
  for (let i = 4; i < data.length + 8; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(data.length + 8, ~crc);
  return out;
}

async function png(image) {
  const rows = new Uint8Array((WIDTH + 1) * HEIGHT); // each row starts with its filter, 0
  for (let y = 0; y < HEIGHT; y++) rows.set(image.subarray(y * WIDTH, (y + 1) * WIDTH), y * (WIDTH + 1) + 1);
  const head = new Uint8Array(13), view = new DataView(head.buffer);
  view.setUint32(0, WIDTH);
  view.setUint32(4, HEIGHT);
  head.set([8, 3], 8); // 8 bits, a palette
  const palette = Object.values(INKS).flatMap((ink) => Array.from({ length: LEVELS }, (_, n) => (
    ink.map((c, i) => Math.round(PAGE[i] + ((c - PAGE[i]) * n) / (LEVELS - 1))))).flat());
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("PLTE", new Uint8Array(palette)),
    chunk("IDAT", await through(rows, new CompressionStream("deflate"))), chunk("IEND", new Uint8Array())]).arrayBuffer();
}

export const CARD = { width: WIDTH, height: HEIGHT };

// Everything is plain text. A letter that the font lacks becomes a question mark.
export async function card({ address, kind, title, change, who, place, foot }) {
  const letters = await loadFont();
  const image = new Uint8Array(WIDTH * HEIGHT);
  for (let y = 0; y < HEIGHT; y++) image.fill(2 * LEVELS + LEVELS - 1, y * WIDTH, y * WIDTH + 16); // the blue edge
  line(image, letters, "brand", "white", "Nullcline", 92);
  line(image, letters, "small", "soft", address, 90, WIDTH - LEFT - width(letters.faces.small, address));
  line(image, letters, "small", "soft", kind, 156);
  const lines = wrap(letters.faces.title, title);
  if (lines.length > 2) line(image, letters, "text", "white", title, 296); // no result so far is that long
  else lines.forEach((text, i) => line(image, letters, "title", "white", text, (lines.length > 1 ? 262 : 296) + i * 104));
  line(image, letters, "text", "blue", change, 440);
  line(image, letters, "text", "white", who, 502);
  line(image, letters, "small", "soft", place, 546);
  line(image, letters, "small", "soft", foot, 596);
  return png(image);
}
