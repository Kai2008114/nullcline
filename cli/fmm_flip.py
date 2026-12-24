#!/usr/bin/env python3
"""A small flip-graph walk for matrix multiplication schemes over ZT, to start from.

    python cli/fmm_flip.py --n 3x3x3 --steps 2000000 --out scheme.json
    python cli/fmm_flip.py --start scheme.json --steps 5000000 --seed 7 --out better.json
    node causes/fmm/verify.mjs --ring ZT --scheme scheme.json

It starts from the schoolbook scheme of a format, or from a scheme in the full format of
causes/fmm/README.md, and repeats one move: two products that share a factor are rewritten
as two others with the same sum (Kauers and Moosbauer, 2022). When two products then share
two factors they merge, and the rank falls by one. Every coefficient stays -1, 0 or 1.

The same start, steps and seed give the same file on every computer: integers only, and
its own random numbers. It writes the scheme of the lowest rank it met.

This is a place to start and not a way to a record. It gets no further once no pair of
products shares a factor, and it has no move that raises the rank to get out of there.
Standard library only.
"""
import argparse
import json
import sys

_MASK = (1 << 64) - 1
MAX_SIDE = 32
MAX_STEPS = 10 ** 10


class Rng:
    """SplitMix64, as in sim/engine.py."""

    def __init__(self, seed):
        self._s = seed & _MASK

    def below(self, n):
        self._s = (self._s + 0x9E3779B97F4A7C15) & _MASK
        z = self._s
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & _MASK
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & _MASK
        z ^= z >> 31
        return (z * n) >> 64


# A vector with coefficients -1, 0 and 1 is a pair of bit masks: where it is 1, where it is -1.

def add(x, y):
    """The sum of two vectors, or None if a coefficient would leave -1, 0, 1."""
    p1, n1 = x
    p2, n2 = y
    if p1 & p2 or n1 & n2:
        return None
    return ((p1 & ~n2) | (p2 & ~n1), (n1 & ~p2) | (n2 & ~p1))


def neg(x):
    return (x[1], x[0])


def starts_negative(x):
    p, n = x
    return (n & -n) < (p & -p) if p and n else bool(n)


def norm(term):
    """The same product with its first two factors starting with 1; the third carries the sign."""
    a, b, c = term
    if starts_negative(a):
        a, c = neg(a), neg(c)
    if starts_negative(b):
        b, c = neg(b), neg(c)
    return (a, b, c)


def key(term, mode):
    """What two products have to share to count as sharing this factor: the factor up to its sign."""
    f = term[mode]
    return neg(f) if mode == 2 and starts_negative(f) else f


def schoolbook(n):
    a, b, c = n
    return [((1 << (i * b + j), 0), (1 << (j * c + k), 0), (1 << (k * a + i), 0))
            for i in range(a) for j in range(b) for k in range(c)]


class Walk:
    def __init__(self, terms):
        self.terms = {}           # slot -> product
        self.live = []            # the slots in use, for a random choice
        self.place = {}           # slot -> its index in live
        self.shared = ({}, {}, {})  # per factor: key -> slots, in the order they came
        self.next = 0
        for t in terms:
            self.settle(t)

    def _put(self, t):
        s = self.next
        self.next += 1
        self.terms[s] = t
        self.place[s] = len(self.live)
        self.live.append(s)
        for m in range(3):
            self.shared[m].setdefault(key(t, m), []).append(s)

    def _drop(self, s):
        t = self.terms.pop(s)
        i = self.place.pop(s)
        last = self.live.pop()
        if last != s:
            self.live[i] = last
            self.place[last] = i
        for m in range(3):
            k = key(t, m)
            slots = self.shared[m][k]
            slots.remove(s)
            if not slots:
                del self.shared[m][k]

    def settle(self, t):
        """Adds a product. One that shares two factors with another is merged into it first."""
        while True:
            if not (t[0][0] | t[0][1]) or not (t[1][0] | t[1][1]) or not (t[2][0] | t[2][1]):
                return
            a, b, c = t = norm(t)
            merged = None
            for s in self.shared[0].get(a, ()):
                o = self.terms[s]
                if o[1] == b:
                    r = add(o[2], c)
                    if r is not None:
                        merged = (s, (a, b, r))
                        break
                if o[2] == c or o[2] == neg(c):
                    r = add(o[1], b if o[2] == c else neg(b))
                    if r is not None:
                        merged = (s, (a, r, o[2]))
                        break
            if merged is None:
                for s in self.shared[1].get(b, ()):
                    o = self.terms[s]
                    if o[2] == c or o[2] == neg(c):
                        r = add(o[0], a if o[2] == c else neg(a))
                        if r is not None:
                            merged = (s, (r, b, o[2]))
                            break
            if merged is None:
                self._put(t)
                return
            self._drop(merged[0])
            t = merged[1]

    def step(self, rng):
        """Tries one move. Returns whether it was made."""
        s = self.live[rng.below(len(self.live))]
        m = rng.below(3)
        t = self.terms[s]
        slots = self.shared[m][key(t, m)]
        if len(slots) < 2:
            return False
        o = slots[rng.below(len(slots) - 1)]
        if o == s:
            o = slots[-1]
        u = self.terms[o]
        if m == 2 and u[2] != t[2]:  # equal up to the sign: move the sign to the first factor
            u = (neg(u[0]), u[1], t[2])
        x, y = ((1, 2), (0, 2), (0, 1))[m]
        if rng.below(2):
            x, y = y, x
        minus = rng.below(2)
        # f.tx.ty + f.ux.uy = f.(tx + ux).ty + f.ux.(uy - ty), or with both signs turned
        nx = add(t[x], neg(u[x]) if minus else u[x])
        if nx is None:
            return False
        ny = add(u[y], t[y] if minus else neg(t[y]))
        if ny is None:
            return False
        self._drop(s)
        self._drop(o)
        first, second = [None] * 3, [None] * 3
        first[m], first[x], first[y] = t[m], nx, t[y]
        second[m], second[x], second[y] = t[m], u[x], ny
        self.settle(tuple(first))
        self.settle(tuple(second))
        return True

    def products(self):
        return sorted(self.terms.values())


def read_scheme(path):
    with open(path, encoding="utf-8") as f:
        s = json.load(f)
    if not isinstance(s, dict) or not all(k in s for k in ("n", "u", "v", "w")):
        raise ValueError("the start has to be a scheme in the full format: n, m, u, v, w")
    n = s["n"]
    if not (isinstance(n, list) and len(n) == 3 and all(type(v) is int and 1 <= v <= MAX_SIDE for v in n)):
        raise ValueError("n has to be three sizes from 1 to %d" % MAX_SIDE)
    widths = (n[0] * n[1], n[1] * n[2], n[2] * n[0])
    rows = [s["u"], s["v"], s["w"]]
    if not all(isinstance(r, list) for r in rows) or len({len(r) for r in rows}) != 1:
        raise ValueError("u, v and w need one row for every product")
    terms = []
    for r in range(len(rows[0])):
        term = []
        for part, width in zip(rows, widths):
            row = part[r]
            if not isinstance(row, list) or len(row) != width or any(type(v) is not int or not -1 <= v <= 1 for v in row):
                raise ValueError("every row needs %d coefficients that are -1, 0 or 1" % width)
            term.append((sum(1 << i for i, v in enumerate(row) if v == 1), sum(1 << i for i, v in enumerate(row) if v == -1)))
        terms.append(tuple(term))
    return n, terms


def to_scheme(n, products):
    widths = (n[0] * n[1], n[1] * n[2], n[2] * n[0])
    row = lambda f, width: [1 if f[0] >> i & 1 else -1 if f[1] >> i & 1 else 0 for i in range(width)]
    return {"n": list(n), "m": len(products),
            "u": [row(t[0], widths[0]) for t in products],
            "v": [row(t[1], widths[1]) for t in products],
            "w": [row(t[2], widths[2]) for t in products]}


def walk(n, terms, steps, seed):
    """Returns the products of the lowest rank met, the number of moves made, and the last rank."""
    w = Walk(terms)
    rng = Rng(seed)
    best, moves = w.products(), 0
    for _ in range(steps):
        if len(w.live) < 2:
            break
        if w.step(rng):
            moves += 1
            if len(w.live) < len(best):
                best = w.products()
    return best, moves, len(w.live)


def main(argv=None):
    ap = argparse.ArgumentParser(description="A small flip-graph walk for schemes over ZT")
    where = ap.add_mutually_exclusive_group(required=True)
    where.add_argument("--n", help="a format such as 3x3x3: start from its schoolbook scheme")
    where.add_argument("--start", help="a scheme in the full format with coefficients -1, 0 and 1")
    ap.add_argument("--steps", type=int, default=1000000, help="moves to try, default 1000000")
    ap.add_argument("--seed", type=int, default=1, help="0 to 2^53-1, default 1")
    ap.add_argument("--out", required=True, help="where the scheme of the lowest rank is written")
    a = ap.parse_args(argv)
    try:
        if not 1 <= a.steps <= MAX_STEPS:
            raise ValueError("--steps takes 1 to %d" % MAX_STEPS)
        if not 0 <= a.seed < 2 ** 53:
            raise ValueError("--seed takes 0 to 2^53-1")
        if a.start:
            n, terms = read_scheme(a.start)
        else:
            parts = a.n.split("x")
            if len(parts) != 3 or not all(p.isdigit() and 1 <= int(p) <= MAX_SIDE for p in parts):
                raise ValueError("--n takes a format such as 3x3x3, with sizes from 1 to %d" % MAX_SIDE)
            n = [int(p) for p in parts]
            terms = schoolbook(n)
    except (OSError, ValueError) as e:
        ap.error(str(e))
    started = len(Walk(terms).live)
    best, moves, last = walk(n, terms, a.steps, a.seed)
    with open(a.out, "w", encoding="ascii", newline="\n") as f:
        f.write(json.dumps(to_scheme(n, best), separators=(",", ":")) + "\n")
    print(json.dumps({"n": n, "seed": a.seed, "steps": a.steps, "moves": moves,
                      "start_rank": started, "best_rank": len(best), "last_rank": last}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
