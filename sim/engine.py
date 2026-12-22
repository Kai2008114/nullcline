#!/usr/bin/env python3
"""Nullcline deterministic evolution engine (standard library only).

Same (engine_version, scenario_id, params, seed) -> byte-identical canonical
JSON and sha256 state_hash on any IEEE-754 binary64 platform.

Rounding the output alone cannot guarantee that: libm's exp/log/pow/cos differ
in the last bit between platforms, and one flipped bit can move a threshold
crossing by a generation. So the simulation itself uses only operations whose
result is exactly specified:
  * + - * / and math.sqrt (correctly rounded by IEEE-754)
  * math.frexp / ldexp / floor (exact)
  * our own det_exp / det_ln built from those
  * an integer SplitMix64 generator instead of `random`
Do NOT introduce math.exp/log/sin, float `**`, `random`, or sum() over floats
(sum() switched to compensated summation in Python 3.12) into this file.
Any change that alters output must bump the versions named below.

The models are standard theory with illustrative, uncalibrated constants. They
are for exploring qualitative regimes, not for forecasting.
"""
import argparse
import hashlib
import json
import math
import sys

# The shared parts of this file: the deterministic math, Rng, and canonical JSON.
CORE_VERSION = "0.1.0"
MARS = "mars-038g-human"
OCEAN = "ocean-plus4c"

# Every scenario carries its own version, so adding a scenario, or fixing one
# model, leaves every other scenario's verified hashes valid. A change to the
# shared parts alters the output of EVERY scenario, so it has to bump
# CORE_VERSION and each entry here; the hashes pinned in tests/test_e2e.py keep
# failing until it does.
SCENARIO_VERSIONS = {
    MARS: "0.1.0",
    OCEAN: "0.1.0",
}


def scenario_version(scenario_id):
    """The version whose bytes a result of this scenario has to reproduce."""
    if scenario_id not in SCENARIO_VERSIONS:
        raise ValueError("unknown scenario: %r" % (scenario_id,))
    return SCENARIO_VERSIONS[scenario_id]

# name -> (type, min, max). `generations` is fixed per scenario (min == max).
PARAM_SPECS = {
    MARS: {
        "initial_pop": (int, 50, 5000),
        "radiation_mut_mult": (float, 1.0, 10.0),
        "selection_strength": (float, 0.01, 0.3),
        "inbreeding_depression_B": (float, 0.5, 5.0),
        "generations": (int, 500, 500),
    },
    OCEAN: {
        "warming_rate_c_per_century": (float, 1.0, 6.0),
        "ph_drop": (float, 0.1, 0.6),
        "heritability_h2": (float, 0.1, 0.6),
        "dispersal_rate": (float, 0.0, 0.5),
        "generations": (int, 2000, 2000),
    },
}
MAX_SEED = 2 ** 53 - 1  # exactly representable in JavaScript


# --- deterministic math -----------------------------------------------------

_LN2_HI = 0.693147180369123816490
_LN2_LO = 1.90821492927058770002e-10


def det_exp(x):
    if x < -700.0:
        return 0.0
    if x > 700.0:
        raise OverflowError("det_exp argument out of range")
    k = math.floor(x / (_LN2_HI + _LN2_LO) + 0.5)
    r = (x - k * _LN2_HI) - k * _LN2_LO
    acc = 1.0
    for n in range(14, 0, -1):  # Horner form of the Taylor series, |r| < 0.35
        acc = 1.0 + acc * r / n
    return math.ldexp(acc, k)


def det_ln(x):
    if x <= 0.0:
        raise ValueError("det_ln argument must be positive")
    m, e = math.frexp(x)  # m in [0.5, 1)
    if m < 0.7071067811865476:
        m *= 2.0
        e -= 1
    t = (m - 1.0) / (m + 1.0)
    t2 = t * t
    acc = 0.0
    for n in range(23, 0, -2):  # 2*atanh(t)
        acc = acc * t2 + 1.0 / n
    return 2.0 * t * acc + e * _LN2_LO + e * _LN2_HI


class Rng:
    """SplitMix64 stream."""

    _MASK = (1 << 64) - 1

    def __init__(self, scenario_id, seed):
        # Parameters are deliberately not mixed in: runs sharing a seed share
        # random numbers, so differences between them come from the parameters.
        # The scenario's own version, so bumping one scenario reshuffles only its
        # stream. Keep the format: changing it changes every result.
        key = "%s|%s|%d" % (scenario_version(scenario_id), scenario_id, seed)
        self._s = int.from_bytes(hashlib.sha256(key.encode("ascii")).digest()[:8], "big")

    def uniform(self):
        """Uniform on the open interval (0, 1)."""
        self._s = (self._s + 0x9E3779B97F4A7C15) & self._MASK
        z = self._s
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & self._MASK
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & self._MASK
        z ^= z >> 31
        return ((z >> 12) + 0.5) / 4503599627370496.0

    def normal(self):
        """Standard normal by inverse CDF (Acklam's rational approximation)."""
        p = self.uniform()
        if p < 0.02425 or p > 1.0 - 0.02425:
            q = math.sqrt(-2.0 * det_ln(p if p < 0.5 else 1.0 - p))
            num = ((((-7.784894002430293e-03 * q - 3.223964580411365e-01) * q
                     - 2.400758277161838e+00) * q - 2.549732539343734e+00) * q
                   + 4.374664141464968e+00) * q + 2.938163982698783e+00
            den = (((7.784695709041462e-03 * q + 3.224671290700398e-01) * q
                    + 2.445134137142996e+00) * q + 3.754408661907416e+00) * q + 1.0
            return num / den if p < 0.5 else -num / den
        q = p - 0.5
        r = q * q
        num = ((((-3.969683028665376e+01 * r + 2.209460984245205e+02) * r
                 - 2.759285104469687e+02) * r + 1.383577518672690e+02) * r
               - 3.066479806614716e+01) * r + 2.506628277459239e+00
        den = ((((-5.447609879822406e+01 * r + 1.615858368580409e+02) * r
                 - 1.556989798598866e+02) * r + 6.680131188771972e+01) * r
               - 1.328068155288572e+01) * r + 1.0
        return num * q / den

    def poisson(self, mean):
        if mean <= 0.0:
            return 0
        if mean > 50.0:  # normal approximation with continuity correction
            return max(0, math.floor(mean + math.sqrt(mean) * self.normal() + 0.5))
        u = self.uniform()
        p = det_exp(-mean)
        cdf = p
        k = 0
        while u > cdf and k < 400:
            k += 1
            p = p * mean / k
            cdf += p
        return k


# --- canonical output -------------------------------------------------------

def quantize(v):
    """Round every float to 6 decimals and normalise -0.0 to 0.0."""
    if isinstance(v, float):
        if not math.isfinite(v):
            raise ValueError("non-finite value in simulation output")
        return round(v, 6) + 0.0
    if isinstance(v, dict):
        return {k: quantize(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [quantize(x) for x in v]
    return v


def canonical_json(obj):
    return json.dumps(quantize(obj), sort_keys=True, separators=(",", ":"),
                      ensure_ascii=True, allow_nan=False)


def state_hash(result):
    """sha256 of the canonical JSON of `result` without its state_hash key."""
    body = {k: v for k, v in result.items() if k != "state_hash"}
    return hashlib.sha256(canonical_json(body).encode("ascii")).hexdigest()


def normalize_params(scenario_id, params):
    """Validate params and coerce to canonical types (200.0 -> 200, 3 -> 3.0)."""
    if scenario_id not in PARAM_SPECS:
        raise ValueError("unknown scenario: %r" % (scenario_id,))
    if not isinstance(params, dict):
        raise ValueError("params must be a JSON object")
    spec = PARAM_SPECS[scenario_id]
    unknown = sorted(set(params) - set(spec))
    if unknown:
        raise ValueError("unknown parameter(s): %s" % ", ".join(map(str, unknown)))
    out = {}
    for name, (typ, lo, hi) in spec.items():
        if name not in params:
            if lo != hi:
                raise ValueError("missing parameter: %s" % name)
            out[name] = lo
            continue
        v = params[name]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not lo <= v <= hi:
            raise ValueError("%s must be a number in [%s, %s]" % (name, lo, hi))
        if typ is int:
            if v != int(v):
                raise ValueError("%s must be an integer" % name)
            out[name] = int(v)
        else:
            out[name] = quantize(float(v))
    return out


# --- scenario A: human founder population at 0.38 g --------------------------
#
# Discrete generations. Trait units: index 1.0 = founder (Earth) mean,
# TRAIT_SD index points = one founder phenotypic standard deviation.
#
#  traits      Breeder's equation dz = VA * s * (theta - z) under Gaussian
#              stabilising selection (Lande 1976) + drift Normal(0, VA/Ne).
#              VA is lost to drift and selection, regained by mutation.
#  inbreeding  F' = F + (1-F)/(2Ne). Depression acts through the purged
#              coefficient g (Garcia-Dorado 2012): survival = exp(-B g), so slow
#              inbreeding is purged and fast inbreeding is not.
#  mutation    Segregating load exp(-U_strong); mildly deleterious mutations fix
#              at Kimura's (1962) rate, giving mutational meltdown at low Ne.
#              Radiation scales U; an evolved dna_repair index offsets it.
#  demography  Beverton-Holt recruitment with Poisson sampling. Ne falls with
#              survival (greater variance in family size), closing the feedback.

TRAITS = ("bone_density_index", "cardio_orthostatic_index", "dna_repair_efficiency")
TRAIT_SD = 0.1
FOUNDER_H2 = (0.60, 0.40, 0.35)
EXTINCTION_N = 20


def simulate_mars(p, rng):
    n0 = p["initial_pop"]
    rad = p["radiation_mut_mult"]
    s = p["selection_strength"]
    b = p["inbreeding_depression_B"]
    r0 = 2.4               # surviving offspring per capita at full fitness
    capacity = 4.0 * n0    # habitat scales with the founding settlement
    ne_ratio = 0.5         # upper bound on Ne/N
    purge_d = 0.05         # purging coefficient
    s_mild = 0.004         # heterozygous effect of mildly deleterious mutations
    vm = 0.001             # mutational variance per generation at rad = 1

    # Optima (founder SDs): low g favours genotypes that retain bone and
    # orthostatic tolerance; the repair optimum rises with radiation.
    theta = (2.0, 1.5, 1.2 * det_ln(rad))
    z = [0.0, 0.0, 0.0]
    va = list(FOUNDER_H2)
    n = n0
    f = g = fixed_load = 0.0
    min_pop = n0
    extinction_gen = None
    growth = r0
    traj = []

    def snapshot(gen):
        return {"gen": gen, "pop": n, "F": f,
                "traits": [1.0 + TRAIT_SD * x for x in z]}

    traj.append(snapshot(0))
    for gen in range(1, p["generations"] + 1):
        # Realised mutation pressure: repair removes part of the radiation excess.
        mut = 1.0 + (rad - 1.0) * det_exp(-0.35 * max(0.0, z[2]))

        lag_cost = 0.0
        for i in range(3):
            d = theta[i] - z[i]
            lag_cost += 0.5 * s * d * d
        survival = det_exp(-lag_cost - b * g - fixed_load - 0.03 * mut)
        growth = r0 * survival

        ne = max(2.0, ne_ratio * n * (0.5 + 0.5 * survival))
        inv2ne = 1.0 / (2.0 * ne)

        for i in range(3):
            response = va[i] * s * (theta[i] - z[i])
            z[i] += response + math.sqrt(va[i] / ne) * rng.normal()
            # Only ~5% of selection's variance reduction is permanent allele loss;
            # the rest is linkage disequilibrium that recombination restores.
            va[i] = max(0.0, va[i] * (1.0 - inv2ne) * (1.0 - s * va[i] * 0.05) + vm * mut)
            va[i] = min(va[i], 1.0)

        g = ((1.0 - inv2ne) * g + inv2ne) * (1.0 - 2.0 * purge_d * f)
        f = f + (1.0 - f) * inv2ne

        x = 4.0 * ne * s_mild
        fix_mean = 0.0 if x > 60.0 else 2.0 * ne * (0.4 * mut) * s_mild / (det_exp(x) - 1.0)
        fixed_load += 2.0 * s_mild * rng.poisson(fix_mean)

        n = rng.poisson(n * growth / (1.0 + n * (r0 - 1.0) / capacity))
        min_pop = min(min_pop, n)
        extinct = n < EXTINCTION_N
        if gen % 25 == 0 or extinct:
            traj.append(snapshot(gen))
        if extinct:
            extinction_gen = gen
            break

    if extinction_gen is not None:
        label = "extinct"
    elif f > 0.5 or growth < 1.3 or n < 100:
        # Half the founder heterozygosity gone, almost no reproductive surplus,
        # or too few individuals to absorb a shock.
        label = "bottleneck_fragile"
    else:
        label = "adapted_stable"
    return {
        "extinction_gen": extinction_gen,
        "final_pop": n,
        "final_F": f,
        "final_traits": {name: 1.0 + TRAIT_SD * z[i] for i, name in enumerate(TRAITS)},
        "final_growth_rate": growth,
        "min_pop": min_pop,
        "phase_label": label,
        "trajectory": traj,
    }


# --- scenario B: warming, acidifying ocean food chain ------------------------
#
# One step = 0.1 year. Warming and acidification ramp for 100 years (steps
# 1..1000), then hold for 100 years. Biomass is relative to the pre-warming
# equilibrium, which is exactly (1, 1, 1) by construction.
#
#  ecology     Three-level Lotka-Volterra chain, integrated in log space so
#              biomass stays positive; metabolic loss rises with temperature.
#  evolution   T_opt chases the environment, dT_opt = VA * gamma * lag, the
#              moving-optimum model of Lynch & Lande (1993), scaled by each
#              guild's generations per step. Scarce guilds lose usable VA, which
#              is the feedback that creates a tipping point.
#  dispersal   Gene flow from warmer-adapted populations reduces lag but exports
#              biomass.

GUILDS = ("calcifier_base", "mid_forager", "apex_predator")
OCEAN_DT = 0.1
COLLAPSE_BIOMASS = 0.02


def simulate_ocean(p, rng):
    warming = p["warming_rate_c_per_century"]
    ph_drop = p["ph_drop"]
    h2 = p["heritability_h2"]
    disp = p["dispersal_rate"]
    ramp = 1000
    tol2 = (4.0, 9.0, 14.0)         # thermal niche width squared, C^2
    gens_per_step = (0.08, 0.05, 0.03)
    loss = (0.8, 0.35, 0.15)        # metabolic loss, per year
    graze = (0.8, 0.30)             # loss to the level above, per year
    selfreg = (0.0, 0.25, 0.20)     # density-dependent loss, per year
    k1 = 2.0                        # base carrying capacity / equilibrium
    gain = (loss[0] + graze[0], loss[1] + graze[1] + selfreg[1], loss[2] + selfreg[2])

    x = [1.0, 1.0, 1.0]
    topt = [0.0, 0.0, 0.0]
    collapse_gen = [None, None, None]
    noise = 0.0
    traj = []

    def snapshot(gen, env):
        return {"gen": gen, "env_c": env, "biomass": list(x),
                "t_opt_lag": [env - t for t in topt]}

    traj.append(snapshot(0, 0.0))
    env = 0.0
    for gen in range(1, p["generations"] + 1):
        frac = min(1.0, gen / ramp)
        env = warming * frac
        noise = 0.95 * noise + 0.12 * rng.normal()   # AR(1), sd about 0.38 C
        temp = env + noise
        q = det_exp(0.03 * env)                      # Q10 about 1.35
        calcify = det_exp(-0.9 * ph_drop * frac)

        w = []
        for i in range(3):
            d = temp - topt[i]
            w.append(det_exp(-0.5 * d * d / tol2[i]))

        export = 0.08 * disp
        rate = (
            gain[0] * w[0] * calcify * (k1 - x[0]) / (k1 - 1.0)
            - loss[0] * q - graze[0] * x[1] - export,
            gain[1] * w[1] * x[0] - loss[1] * q - graze[1] * x[2]
            - selfreg[1] * x[1] - export,
            gain[2] * w[2] * x[1] - loss[2] * q - selfreg[2] * x[2] - export,
        )

        for i in range(3):
            drift = rng.normal()  # always drawn, keeping the stream aligned
            if collapse_gen[i] is not None:
                continue
            lag = env - topt[i]
            va = h2 * x[i] / (x[i] + 0.25) * 1.25    # equals h2 at x = 1
            topt[i] += gens_per_step[i] * va * lag / (tol2[i] + 1.0)
            topt[i] += 0.006 * disp * lag
            topt[i] += 0.002 * math.sqrt(va * gens_per_step[i] / x[i]) * drift
            x[i] *= det_exp(OCEAN_DT * rate[i])
            if x[i] < COLLAPSE_BIOMASS:
                x[i] = 0.0
                collapse_gen[i] = gen

        if gen % 100 == 0:
            traj.append(snapshot(gen, env))

    collapsed = [GUILDS[i] for i in range(3) if collapse_gen[i] is not None]
    tipping = [t for t in collapse_gen if t is not None]
    if collapse_gen[0] is not None or len(collapsed) == 3:
        label = "total_collapse"      # no primary production left
    elif collapsed or min(x) < 0.25:
        label = "trophic_shift"       # a guild is gone or functionally marginal
    else:
        label = "coexistence_adapted"
    return {
        "collapsed_guilds": collapsed,
        "tipping_gen": min(tipping) if tipping else None,
        "final_biomass": {name: x[i] for i, name in enumerate(GUILDS)},
        # For a collapsed guild: lag of its last living T_opt behind today.
        "final_t_opt_lag": {name: env - topt[i] for i, name in enumerate(GUILDS)},
        "phase_label": label,
        "trajectory": traj,
    }


SIMULATORS = {MARS: simulate_mars, OCEAN: simulate_ocean}


def run(scenario_id, params, seed):
    """Run a scenario; returns a quantized result dict including state_hash."""
    params = normalize_params(scenario_id, params)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= MAX_SEED:
        raise ValueError("seed must be an integer in [0, 2^53-1]")
    result = SIMULATORS[scenario_id](params, Rng(scenario_id, seed))
    result.update(engine_version=scenario_version(scenario_id), scenario_id=scenario_id,
                  params=params, seed=seed)
    result = quantize(result)
    result["state_hash"] = state_hash(result)
    return result


def main(argv=None):
    ap = argparse.ArgumentParser(description="Nullcline deterministic evolution engine")
    ap.add_argument("--scenario", required=True, choices=sorted(SIMULATORS))
    ap.add_argument("--params", required=True,
                    help="JSON object, or '-' to read it from stdin "
                         "(Windows PowerShell 5.1 strips quotes from inline JSON)")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--version", action="version", version="core %s; %s" % (
        CORE_VERSION, ", ".join("%s %s" % kv for kv in sorted(SCENARIO_VERSIONS.items()))))
    a = ap.parse_args(argv)
    try:
        # utf-8-sig: PowerShell pipes may prepend a BOM
        text = sys.stdin.buffer.read().decode("utf-8-sig") if a.params == "-" else a.params
        result = run(a.scenario, json.loads(text), a.seed)
    except ValueError as e:
        ap.error(str(e))
    print(canonical_json(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
