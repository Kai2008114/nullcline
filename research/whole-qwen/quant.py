"""Quantizers for a weight matrix W (rows x cols) under the second moments H of its inputs.

error = sum_r d_r H d_r^T / sum_r w_r H w_r^T. H = M^T D M with M unit lower triangular, so columns are
rounded one after another and each corrects for the errors of those before it (GPTQ / LDLQ). The step of
column j is c / sqrt(D_j). Sizes are ideal entropy codes, 32 groups of columns, tables not counted.
"""
import numpy as np


def factor(H, damp):
    H = H.astype(np.float64)
    H = H + np.eye(len(H)) * damp * np.trace(H) / len(H)
    U = np.linalg.cholesky(H[::-1, ::-1])[::-1, ::-1].T      # H = U^T U, U lower triangular
    d = np.diag(U).copy()
    return (U / d[:, None]).astype(np.float32), d ** 2


def d8(x):
    """Nearest point with whole coordinates and an even sum; x is n x 8."""
    r = np.rint(x)
    odd = np.flatnonzero(r.sum(1) % 2)
    e = x[odd] - r[odd]
    k = np.abs(e).argmax(1)
    r[odd, k] += np.where(e[np.arange(len(odd)), k] >= 0, 1, -1)
    return r


def e8(x):
    a, b = d8(x), d8(x - .5) + .5
    return np.where((((x - a) ** 2).sum(1) <= ((x - b) ** 2).sum(1))[:, None], a, b)


def entropy(v):
    n = np.unique(v, return_counts=True)[1]
    return float(-(n * np.log2(n / n.sum())).sum())


def bits(codes, lattice):
    """codes: rows x cols. Columns are grouped by their mean square, as a stored table would do."""
    order = np.argsort((codes ** 2).mean(0))
    total = 0.0
    for g in np.array_split(order, 32):
        c = codes[:, g]
        if lattice != "e8":
            total += entropy(c)
            continue
        q = c.T.reshape(-1, 8)
        half = q[:, 0] % 1 != 0
        total += entropy(half)
        for h in (q[~half], q[half] - .5):
            if len(h):
                total += entropy(h[:, :7]) 
                parity = h[:, :7].sum(1) % 2             # the last coordinate has a known parity
                total += sum(entropy(h[parity == p, 7]) for p in (0, 1) if (parity == p).any())
    return total


def run(W, M, D, c, lattice):
    rows, cols = W.shape
    step = (c / np.sqrt(D)).astype(np.float32)
    E = np.zeros((cols, rows), np.float32)
    codes = np.zeros((rows, cols), np.float32)
    for j in range(cols):
        t = W[:, j] - (M[j, :j] @ E[:j] if j else 0)
        x = t / step[j]
        q = e8(x.reshape(-1, 8)).reshape(-1) if lattice == "e8" else np.rint(x)
        codes[:, j] = q
        E[j] = q * step[j] - W[:, j]
    return codes, W + E.T


def error(W, Q, H):
    d = (Q - W).astype(np.float64)
    w = W.astype(np.float64)
    return float(((d @ H) * d).sum() / ((w @ H) * w).sum())


def quantize(W, H, target, lattice, damp=.02, tries=5):
    """Finds c so that the error on H is the target, within 1%. Returns the matrix, bits and error."""
    W = W.astype(np.float32)
    M, D = factor(H, damp)
    w = W.astype(np.float64)
    c = np.sqrt(target * ((w @ H) * w).sum() / W.size * (12 if lattice != "e8" else 1 / .0717))
    for _ in range(tries):
        codes, Q = run(W, M, D, c, lattice)
        e = error(W, Q, H)
        if abs(e / target - 1) < .01:
            break
        c *= np.sqrt(target / e)
    return Q, bits(codes, lattice), e


def rtn4(W, group=128):
    """The rule of baseline/: 16 steps per group of 128 weights, scale = largest / 7."""
    g = W.reshape(-1, group)
    s = np.abs(g).max(1, keepdims=True) / 7
    s[s == 0] = 1
    return (np.clip(np.rint(g / s), -8, 7) * s).reshape(W.shape), W.size * (4 + 16 / group)
