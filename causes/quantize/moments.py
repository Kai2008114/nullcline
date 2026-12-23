#!/usr/bin/env python3
"""How data/moments-a.bin and data/moments-b.bin were made. Not needed to take part.

    python causes/quantize/moments.py model.safetensors BOOKS_DIR OUT_DIR

model.safetensors is Qwen3-0.6B at revision c1899de289a04d12100db370d81485cdf75e47ca, and BOOKS_DIR
holds the Project Gutenberg files pgN.txt named below. Needs numpy and tokenizers 0.x, and about
30 minutes on a laptop. Floating point sums differ between machines, so the files you get will be
close to the published ones, not equal; the published ones are what the tasks are checked against.

The model runs layers 0 to 13 in float32 on windows of 512 tokens, with no special tokens. The
input of layer 13's MLP (after its RMSNorm) is collected, and each file is the mean of x x^T over
all tokens of one set of books: the upper triangle, row by row, as little-endian float32.
"""
import json
import re
import sys

import numpy as np
from tokenizers import Tokenizer

SETS = {"a": [1342, 2701, 84, 2600, 23962, 13951], "b": [1661, 98, 11, 4300, 24264, 2229],
        "c": [1400, 345, 2554, 5200, 1232, 25328]}  # c is not published: it only shows how methods carry over
LENGTH, WINDOWS, LAYER = 512, 8, 13  # 8 windows spread evenly over each book


def main(model, books, out):
    with open(model, "rb") as f:
        size = int.from_bytes(f.read(8), "little")
        header = json.loads(f.read(size))
    data = np.memmap(model, np.uint16, "r", offset=8 + size)

    def tensor(name):
        info = header[name]
        a, b = (x // 2 for x in info["data_offsets"])
        return (np.asarray(data[a:b]).astype(np.uint32) << 16).view(np.float32).reshape(info["shape"])

    tok = Tokenizer.from_file(model.replace("model.safetensors", "tokenizer.json"))

    def windows(numbers):
        out = []
        for n in numbers:
            text = open("%s/pg%d.txt" % (books, n), encoding="utf-8").read().replace("\r\n", "\n")
            text = re.split(r"\*\*\* END OF", re.split(r"\*\*\* START OF.*?\*\*\*", text, maxsplit=1)[1])[0]
            ids = tok.encode(text).ids
            out += [ids[s:s + LENGTH] for s in ((len(ids) - LENGTH) * j // (WINDOWS - 1) for j in range(WINDOWS))]
        return np.array(out)

    def rms(x, w):
        return x / np.sqrt((x * x).mean(-1, keepdims=True) + 1e-6) * w

    inv = 1.0 / (1e6 ** (np.arange(0, 128, 2) / 128))
    angle = np.outer(np.arange(LENGTH), inv)
    cos, sin = np.cos(angle).astype(np.float32), np.sin(angle).astype(np.float32)
    mask = np.triu(np.full((LENGTH, LENGTH), -1e9, np.float32), 1)

    def rope(q):
        a, b = q[..., :64], q[..., 64:]
        return np.concatenate([a * cos - b * sin, b * cos + a * sin], -1)

    def attention(p, y):
        n = len(y)
        q = rms((y @ p["self_attn.q_proj"].T).reshape(n, LENGTH, 16, 128), p["self_attn.q_norm"]).transpose(0, 2, 1, 3)
        k = rms((y @ p["self_attn.k_proj"].T).reshape(n, LENGTH, 8, 128), p["self_attn.k_norm"]).transpose(0, 2, 1, 3)
        v = (y @ p["self_attn.v_proj"].T).reshape(n, LENGTH, 8, 128).transpose(0, 2, 1, 3)
        q, k, v = rope(q), np.repeat(rope(k), 2, 1), np.repeat(v, 2, 1)
        s = np.ascontiguousarray(q) @ np.ascontiguousarray(k.transpose(0, 1, 3, 2)) / np.float32(128 ** 0.5) + mask
        s = np.exp(s - s.max(-1, keepdims=True))
        s /= s.sum(-1, keepdims=True)
        return (s @ np.ascontiguousarray(v)).transpose(0, 2, 1, 3).reshape(n, LENGTH, 2048) @ p["self_attn.o_proj"].T

    upper = np.triu_indices(1024)
    embed = tensor("model.embed_tokens.weight")
    for name, numbers in SETS.items():
        x = embed[windows(numbers)]
        for i in range(LAYER + 1):
            prefix = "model.layers.%d." % i
            p = {k[len(prefix):-len(".weight")]: tensor(k) for k in header if k.startswith(prefix)}
            for c in range(0, len(x), 12):
                y = x[c:c + 12]
                y = y + attention(p, rms(y, p["input_layernorm"]))
                z = rms(y, p["post_attention_layernorm"])
                if i < LAYER:
                    g = z @ p["mlp.gate_proj"].T
                    x[c:c + 12] = y + (g / (1 + np.exp(-g)) * (z @ p["mlp.up_proj"].T)) @ p["mlp.down_proj"].T
                else:
                    x[c:c + 12] = z
        flat = x.reshape(-1, 1024).astype(np.float64)
        moments = flat.T @ flat / len(flat)
        moments[upper].astype("<f4").tofile("%s/moments-%s.bin" % (out, name))
        print(name, len(flat), "tokens")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
