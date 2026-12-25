"""python whole.py MODEL_DIR BOOKS_DIR OUT.json VARIANT [WIKITEXT.txt]   (VARIANT: fp rtn4 z e8)"""
import json, re, sys, time
import numpy as np
from tokenizers import Tokenizer
from quant import error, quantize, rtn4

A = [1342, 2701, 84, 2600, 23962, 13951]
C = [1400, 345, 2554, 5200, 1232, 25328]
KEYS = ("q_proj", "k_proj", "v_proj", "o_proj")


class Model:
    def __init__(self, folder):
        path = folder + "/model.safetensors"
        with open(path, "rb") as f:
            size = int.from_bytes(f.read(8), "little")
            self.header = json.loads(f.read(size))
        self.data = np.memmap(path, np.uint16, "r", offset=8 + size)
        c = json.load(open(folder + "/config.json"))
        self.layers, self.heads, self.kv = c["num_hidden_layers"], c["num_attention_heads"], c["num_key_value_heads"]
        self.dim, self.eps, self.theta = c["head_dim"], c["rms_norm_eps"], c["rope_theta"]
        assert c["tie_word_embeddings"]

    def tensor(self, name):
        info = self.header[name]
        assert info["dtype"] == "BF16"
        a, b = (x // 2 for x in info["data_offsets"])
        return (np.asarray(self.data[a:b]).astype(np.uint32) << 16).view(np.float32).reshape(info["shape"])

    def layer(self, i):
        p = "model.layers.%d." % i
        return {k[len(p):-len(".weight")]: self.tensor(k) for k in self.header if k.startswith(p)}

    def rms(self, x, w):
        return x / np.sqrt((x * x).mean(-1, keepdims=True) + self.eps) * w

    def rope(self, q):
        half = self.dim // 2
        t = np.outer(np.arange(q.shape[-2]), 1 / self.theta ** (np.arange(0, self.dim, 2) / self.dim))
        cos, sin = np.cos(t).astype(np.float32), np.sin(t).astype(np.float32)
        a, b = q[..., :half], q[..., half:]
        return np.concatenate([a * cos - b * sin, b * cos + a * sin], -1)

    def mix(self, p, y):
        """Everything of attention before o_proj."""
        n, L, _ = y.shape
        def split(name, h):
            return (y @ p["self_attn." + name].T).reshape(n, L, h, self.dim)
        q = self.rope(self.rms(split("q_proj", self.heads), p["self_attn.q_norm"]).transpose(0, 2, 1, 3))
        k = self.rope(self.rms(split("k_proj", self.kv), p["self_attn.k_norm"]).transpose(0, 2, 1, 3))
        v = split("v_proj", self.kv).transpose(0, 2, 1, 3)
        r = self.heads // self.kv
        k, v = np.repeat(k, r, 1), np.repeat(v, r, 1)
        s = q @ k.transpose(0, 1, 3, 2) / np.float32(self.dim ** .5) + np.triu(np.full((L, L), -1e9, np.float32), 1)
        s = np.exp(s - s.max(-1, keepdims=True))
        s /= s.sum(-1, keepdims=True)
        return (s @ v).transpose(0, 2, 1, 3).reshape(n, L, -1)

    def gate(self, p, z):
        g = z @ p["mlp.gate_proj"].T
        return g / (1 + np.exp(-np.clip(g, -80, 80))) * (z @ p["mlp.up_proj"].T)


def chunks(x):
    step = max(1, 4096 // x.shape[1])
    return [slice(i, i + step) for i in range(0, len(x), step)]


def moments(f, x):
    H = 0
    for c in chunks(x):
        y = f(x[c])
        y = y.reshape(-1, y.shape[-1])
        H = H + (y.T @ y).astype(np.float64)
    return H / (x.shape[0] * x.shape[1])


def advance(m, p, x):
    for c in chunks(x):
        y = x[c] + m.mix(p, m.rms(x[c], p["input_layernorm"])) @ p["self_attn.o_proj"].T
        x[c] = y + m.gate(p, m.rms(y, p["post_attention_layernorm"])) @ p["mlp.down_proj"].T


def loss(m, head, x, ids):
    w, total = m.tensor("model.norm.weight"), 0.0
    for i in range(len(x)):
        h = m.rms(x[i, :-1], w)
        for a in range(0, len(h), 256):
            s = h[a:a + 256] @ head.T
            top = s.max(1, keepdims=True)
            t = ids[i, a + 1:a + 1 + len(s)]
            total += float((top[:, 0] + np.log(np.exp(s - top).sum(1)) - s[np.arange(len(s)), t]).sum())
    return total / (len(x) * (x.shape[1] - 1))


def solve(m, calib, texts, variant, log=print):
    embed = m.tensor("model.embed_tokens.weight")
    weights = embed.size
    size = embed.size * 16.0
    if variant != "fp":
        embed, size = rtn4(embed)
    x = embed[calib]
    sets = {k: embed[v] for k, v in texts.items()}
    rows, layer_bits, layer_weights = [], 0.0, 0
    for i in range(m.layers):
        t, p = time.time(), m.layer(i)

        def do(names, H):
            nonlocal layer_bits, layer_weights
            for name in names:
                W = p[name]
                layer_weights += W.size
                if variant == "fp":
                    layer_bits += W.size * 16
                    continue
                Q, b = rtn4(W)
                target = e = error(W, Q, H)
                if variant != "rtn4":
                    Q, b, e = quantize(W, H, target, variant)
                p[name] = Q
                layer_bits += b
                rows.append([i, name, b / W.size, target, e])
        if variant != "fp":
            norm = lambda y: m.rms(y, p["input_layernorm"])
            do(["self_attn." + k for k in KEYS[:3]], moments(norm, x))
            do(["self_attn.o_proj"], moments(lambda y: m.mix(p, norm(y)), x))
            mid = np.concatenate([x[c] + m.mix(p, norm(x[c])) @ p["self_attn.o_proj"].T for c in chunks(x)])
            post = lambda y: m.rms(y, p["post_attention_layernorm"])
            do(["mlp.gate_proj", "mlp.up_proj"], moments(post, mid))
            do(["mlp.down_proj"], moments(lambda y: m.gate(p, post(y)), mid))
            del mid
            advance(m, p, x)
        else:
            do([k for k in p if k.endswith("_proj")], None)
        for s in sets.values():
            advance(m, p, s)
        log("layer %d: %.3f bits a weight so far, %.0f s" % (i, layer_bits / layer_weights, time.time() - t), flush=True)
    return {"variant": variant, "layer_bpw": layer_bits / layer_weights, "bytes": (layer_bits + size) / 8,
            "weights": weights + layer_weights, "loss": {k: loss(m, embed, s, texts[k]) for k, s in sets.items()}, "matrices": rows}


def books(tok, folder, numbers, length=512, count=8):
    out = []
    for n in numbers:
        text = open("%s/pg%d.txt" % (folder, n), encoding="utf-8-sig").read().replace("\r\n", "\n")
        text = re.split(r"\*\*\* END OF", re.split(r"\*\*\* START OF.*?\*\*\*", text, maxsplit=1)[1])[0]
        ids = tok.encode(text).ids
        out += [ids[s:s + length] for s in ((len(ids) - length) * j // (count - 1) for j in range(count))]
    return np.array(out)


if __name__ == "__main__":
    folder, shelf, out, variant = sys.argv[1:5]
    tok = Tokenizer.from_file(folder + "/tokenizer.json")
    texts = {"books_c": books(tok, shelf, C)}
    if len(sys.argv) > 5:
        ids = tok.encode(open(sys.argv[5], encoding="utf-8").read()).ids
        texts["wikitext2"] = np.array(ids[:40 * 2048]).reshape(40, 2048)
    r = solve(Model(folder), books(tok, shelf, A), texts, variant)
    json.dump(r, open(out, "w"), indent=1)
    print({k: v for k, v in r.items() if k != "matrices"})
