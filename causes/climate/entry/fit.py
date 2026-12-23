"""Writes the station parameters that the encoder sends: fit.py TARGET OUT

Needs numpy. For each station, a seasonal curve (mean and two waves) and a place on a map in
3 dimensions, chosen so that correlation falls with distance as a exp(-d^p). The map is learned
from the temperatures alone; it holds no coordinates.
"""
import sys

import numpy as np

d = np.frombuffer(open(sys.argv[1], "rb").read(), np.uint8).reshape(-1, 125)
num = lambda c: np.where((c >= 48) & (c < 58), c - 48, 0).astype(int) @ 10 ** np.arange(c.shape[1])[::-1]
year = num(d[:, 12:16])
_, station = np.unique(num(d[:, 5:11]), return_inverse=True)
N, T, K = station.max() + 1, 156 * 12, 3

A = np.full((T, N), np.nan, np.float32)
for m in range(12):
    c = d[:, 16 + 9 * m : 22 + 9 * m]
    v = num(c) * np.where((c == 45).any(1), -1, 1)
    A[(year - 1871) * 12 + m, station] = np.where(v == -9999, np.nan, v)

ph = 2 * np.pi * (np.arange(12) + 0.5) / 12
wave = np.tile(np.stack([np.ones(12), np.cos(ph), np.sin(ph), np.cos(2 * ph), np.sin(2 * ph)], 1), (T // 12, 1))
curve = np.zeros((N, 5))
for i in range(N):
    k = ~np.isnan(A[:, i])
    curve[i] = np.linalg.lstsq(wave[k], A[k, i], rcond=None)[0]
Z = A - (wave @ curve.T).astype(np.float32)
Z /= np.tile([np.nanstd(Z[m::12]) for m in range(12)], T // 12)[:, None].astype(np.float32)

G, Z = (~np.isnan(Z)).astype(np.float32), np.nan_to_num(Z)
both, D = G.T @ G, (Z**2).T @ G
R = ((Z.T @ Z) / np.sqrt(D * D.T + 1e-6)).astype(np.float32)

# Start from classical scaling, then descend on the squared error of the correlations.
dist = np.sqrt(np.maximum(-np.log(np.clip(R, 0.02, 0.999)), 1e-4)) ** 1.3
J = np.eye(N) - 1 / N
w, U = np.linalg.eigh(-0.5 * J @ (dist * dist) @ J)
X = (U[:, -K:] * np.sqrt(w[-K:]))[:, ::-1].astype(np.float32).copy()
weight = (both / (both + 100) * (R > 0.2) * (1 + 10 * np.clip(R, 0, 1) ** 8)).astype(np.float32)
np.fill_diagonal(weight, 0)
a, p, steps = 0.98269, 1.39, 90  # model.rs uses the same a and p
m1, m2 = np.zeros_like(X), np.zeros_like(X)
for it in range(steps):
    s = (X**2).sum(1)
    d2 = np.maximum(s[:, None] + s[None] - 2 * X @ X.T, 1e-5)
    dp = d2 ** (p / 2)
    f = a * np.exp(-dp)
    e = (f - R) * weight
    c = -e * f * p * dp / d2
    g = c.sum(1)[:, None] * X - c @ X
    m1, m2 = 0.9 * m1 + 0.1 * g, 0.99 * m2 + 0.01 * g * g
    rate = 0.02 * (1 + np.cos(np.pi * it / steps)) + 1e-4
    X = (X - rate * (m1 / (1 - 0.9 ** (it + 1))) / np.sqrt(m2 / (1 - 0.99 ** (it + 1)) + 1e-9)).astype(np.float32)
print("rms error of the correlations", float(np.sqrt((e * (f - R)).sum() / weight.sum())))
np.concatenate([curve, X - X.min(0)], 1).astype("<f4").tofile(sys.argv[2])
