"""A tiny random model in the real file format: does every variant run, and does fp match a plain softmax loss?"""
import json, os, sys, numpy as np
import whole
d = sys.argv[1]; os.makedirs(d, exist_ok=True); r = np.random.default_rng(1)
S = {"model.embed_tokens": (512, 128), "model.norm": (128,)}
for i in range(2):
    p = "model.layers.%d." % i
    S.update({p + "input_layernorm": (128,), p + "post_attention_layernorm": (128,), p + "self_attn.q_norm": (32,), p + "self_attn.k_norm": (32,),
      p + "self_attn.q_proj": (128, 128), p + "self_attn.k_proj": (64, 128), p + "self_attn.v_proj": (64, 128), p + "self_attn.o_proj": (128, 128),
      p + "mlp.gate_proj": (256, 128), p + "mlp.up_proj": (256, 128), p + "mlp.down_proj": (128, 256)})
head, blob, at = {}, b"", 0
for k, s in S.items():
    v = np.ones(s, np.float32) if len(s) == 1 else r.normal(0, .1, s).astype(np.float32)
    raw = (v.view(np.uint32) >> 16).astype("<u2").tobytes()
    head[k + ".weight"] = {"dtype": "BF16", "shape": s, "data_offsets": [at, at + len(raw)]}; blob += raw; at += len(raw)
h = json.dumps(head).encode(); h += b" " * (-len(h) % 8)
open(d + "/model.safetensors", "wb").write(len(h).to_bytes(8, "little") + h + blob)
json.dump(dict(num_hidden_layers=2, num_attention_heads=4, num_key_value_heads=2, head_dim=32, rms_norm_eps=1e-6, rope_theta=1e6, tie_word_embeddings=True), open(d + "/config.json", "w"))
calib, test = r.integers(0, 512, (20, 64)), r.integers(0, 512, (6, 64))
for v in ("fp", "rtn4", "z", "e8"):
    o = whole.solve(whole.Model(d), calib, {"t": test}, v, log=lambda *a, **k: None)
    print(v, round(o["layer_bpw"], 3), o["loss"], [round(x[4] / x[3], 3) for x in o["matrices"]][:7])
