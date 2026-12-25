#!/usr/bin/env python3
"""Run the fruit fly brain model of Shiu et al. (Nature 2024) on the male CNS connectome of Janelia.

This is the script behind https://nullcline.taiwancapex.com/fly-brain. It holds no model of its own:
the neurons and synapses are those of https://github.com/philshiu/Drosophila_brain_model (MIT), which has
to be cloned next to the data. What is ours is the conversion of a second connectome into its input, and
one number, --scale, by which every synapse weight is multiplied.

    pip install brian2 pandas pyarrow
    git clone https://github.com/philshiu/Drosophila_brain_model shiu
    python cli/fly_brain.py fetch data            # 565 MB from Janelia, CC BY 4.0
    python cli/fly_brain.py convert data
    python cli/fly_brain.py run data shiu --group sugar --scale 0.5

A run is not deterministic: the input is a Poisson process and Brian2 draws it anew each time.
Nothing here is a claim about a living fly. See the page for what was and was not checked.
"""
import argparse
import json
import os
import sys
import time
import urllib.request

RELEASE = "https://storage.googleapis.com/flyem-male-cns/v1.0/connectome-data/flat-connectome/"
FILES = {
    "weights": "connectome-weights-male-cns-v1.0-minconf-0.5-traced-only.feather",
    "transmitters": "body-neurotransmitters-male-cns-v1.0.feather",
    "annotations": "body-annotations-male-cns-v1.0-minconf-0.5.feather",
}
# The model has one sign per neuron. Shiu et al. take GABA and glutamate as inhibitory; histamine is our addition.
INHIBITORY = ("gaba", "glutamate", "histamine")
# Taste of the labellar bristle types as Tastekin et al. (bioRxiv 2025.08.25.671814) propose it from the
# shape of the neurons. Nobody measured it in this fly.
GROUPS = {
    "sugar": ("LB3b", "LB3c"),
    "water": ("LB3a",),
    "bitter": ("LB1a", "LB1b", "LB1c", "LB1d"),
}
WEIGHT_MV = 0.275  # Shiu's weight of one synapse, fitted to another fly
INPUT_FACTOR = 250  # and how much stronger a synapse of the input is


def fetch(folder):
    os.makedirs(folder, exist_ok=True)
    for name in FILES.values():
        path = os.path.join(folder, name)
        if os.path.exists(path):
            continue
        print("fetching", name, flush=True)
        urllib.request.urlretrieve(RELEASE + name, path + ".part")
        os.replace(path + ".part", path)


def convert(folder):
    import numpy as np
    import pandas as pd
    import pyarrow.feather as feather

    read = lambda key, columns: feather.read_table(os.path.join(folder, FILES[key]), columns=columns).to_pandas()
    w = read("weights", ["body_pre", "body_post", "weight"])
    ids = np.unique(np.concatenate([w.body_pre.values, w.body_post.values]))
    transmitter = read("transmitters", ["body", "consensus_nt"]).set_index("body")["consensus_nt"].reindex(ids)
    sign = np.where(transmitter.isin(INHIBITORY).values, -1, 1)
    index = pd.Series(np.arange(len(ids)), index=ids)
    pre, post = index.loc[w.body_pre.values].values, index.loc[w.body_post.values].values
    table = pd.DataFrame({
        "Presynaptic_ID": w.body_pre.values, "Postsynaptic_ID": w.body_post.values,
        "Presynaptic_Index": pre, "Postsynaptic_Index": post,
        "Connectivity": w.weight.values, "Excitatory": sign[pre],
    })
    table["Excitatory x Connectivity"] = table.Connectivity * table.Excitatory
    table.to_parquet(os.path.join(folder, "connectivity.parquet"))
    pd.DataFrame({"Completed": True}, index=pd.Index(ids, name="bodyId")).to_csv(os.path.join(folder, "completeness.csv"))

    a = read("annotations", ["bodyId", "type", "class", "instance", "superclass"])
    a = a[a.bodyId.isin(ids)]
    taste = a[a["class"] == "gustatory"]
    groups = {name: [int(b) for b in taste[taste.type.isin(types)].bodyId] for name, types in GROUPS.items()}
    motor = {r.instance: int(r.bodyId) for r in a[a.superclass == "cb_motor"].itertuples() if isinstance(r.instance, str)}
    with open(os.path.join(folder, "groups.json"), "w") as f:
        json.dump({"groups": groups, "motor": motor}, f)
    print(json.dumps({"neurons": len(ids), "connections": len(table), "synapses": int(table.Connectivity.sum()),
                      "groups": {k: len(v) for k, v in groups.items()}, "motor_neurons": len(motor)}))


def run(folder, shiu, group, scale, milliseconds):
    sys.path.insert(0, shiu)
    import pandas as pd
    from brian2 import Network, mV, ms, prefs
    prefs.codegen.target = "numpy"  # slow, but needs no C compiler
    import model

    comp, con = os.path.join(folder, "completeness.csv"), os.path.join(folder, "connectivity.parquet")
    with open(os.path.join(folder, "groups.json")) as f:
        g = json.load(f)
    place = {body: i for i, body in enumerate(pd.read_csv(comp, index_col=0).index)}
    params = dict(model.default_params)
    params["w_syn"] = WEIGHT_MV * scale * mV
    params["f_poi"] = INPUT_FACTOR / scale  # the push from the input stays what it was
    started = time.time()
    neurons, synapses, monitor = model.create_model(comp, con, params)
    inputs, neurons = model.poi(neurons, [place[b] for b in g["groups"][group]], [], params)
    Network(neurons, synapses, monitor, *inputs).run(milliseconds * ms)
    spikes = {int(k): len(v) for k, v in monitor.spike_trains().items() if len(v)}
    rate = lambda name: spikes.get(place[g["motor"][name]], 0) / (milliseconds / 1000)
    print(json.dumps({"group": group, "scale": scale, "ms": milliseconds, "stimulated": len(g["groups"][group]),
                      "fired": len(spikes), "spikes": sum(spikes.values()),
                      "mn9_left_hz": rate("MN9_L"), "mn9_right_hz": rate("MN9_R"), "seconds": round(time.time() - started)}))


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("fetch", "convert"):
        sub.add_parser(name).add_argument("data")
    r = sub.add_parser("run")
    r.add_argument("data")
    r.add_argument("shiu", help="a clone of philshiu/Drosophila_brain_model")
    r.add_argument("--group", choices=sorted(GROUPS), default="sugar")
    r.add_argument("--scale", type=float, default=0.5)
    r.add_argument("--ms", type=float, default=500)
    a = p.parse_args()
    if a.command == "fetch":
        fetch(a.data)
    elif a.command == "convert":
        convert(a.data)
    else:
        run(a.data, a.shiu, a.group, a.scale, a.ms)


if __name__ == "__main__":
    main()
