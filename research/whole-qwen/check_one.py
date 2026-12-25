import sys, time, numpy as np
from quant import *
d = sys.argv[1]
W = (np.fromfile(d + "/reference.bin", "<u2").astype(np.uint32) << 16).view(np.float32).reshape(3072, 1024)
def mom(n):
    S = np.zeros((1024, 1024)); S[np.triu_indices(1024)] = np.fromfile(d + "/moments-%s.bin" % n, "<f4"); return S + np.triu(S, 1).T
A, B = mom("a"), mom("b")
Q, b = rtn4(W); print("rtn4 %d B  A %.4f B %.4f" % (b / 8, error(W, Q, A), error(W, Q, B)), flush=True)
for damp in (.0001, .02):
  for lat in ("z", "e8"):
    t = time.time(); Q, b, e = quantize(W, A, .0182, lat, damp)
    print("%s damp %g: %d B %.3f bpw  A %.4f B %.4f  %.0fs" % (lat, damp, b / 8, b / W.size, e, error(W, Q, B), time.time() - t), flush=True)
