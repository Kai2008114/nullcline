// Computes the world again from its log, epoch by epoch, and compares every hash.
import { World, sha256 } from "./engine.js";
import { Recorder } from "./chronicle.js";
import { roundOf } from "./clock.js";

onmessage = async () => {
  try {
    let world, recorder, last = 0;
    for (let from = 1; ; ) {
      const res = await fetch(`/api/world/log?from=${from}`, { credentials: "omit" });
      if (!res.ok) throw new Error(`the log could not be loaded (${res.status})`);
      const log = await res.json();
      if (!world) { world = new World(log.seed); recorder = new Recorder(); recorder.read(world); last = log.epoch; }
      for (const e of log.epochs) {
        if (e.epoch !== world.epoch + 1) throw new Error(`epoch ${world.epoch + 1} is missing from the log`);
        if (e.drand_round !== roundOf(log, e.epoch)) throw new Error(`epoch ${e.epoch} used another random value than the rules say`);
        world.step(e.beacon, e.designs);
        if (sha256(world.canonical()) !== e.state_hash) return postMessage({ differs: e.epoch });
        postMessage({ frame: recorder.read(world).frame, last });
      }
      from = world.epoch + 1;
      if (!log.epochs.length || world.epoch >= last) break;
    }
    postMessage({ done: world.epoch, hash: sha256(world.canonical()) });
  } catch (err) {
    postMessage({ error: String(err?.message ?? err) });
  }
};
