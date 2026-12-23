// When an epoch closes, and which public random value decides it. The Desk and the replay share this file.
// drand's quicknet: one round every 3 seconds, signed by a group of independent operators.
export const DRAND = { chain: "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971", genesis: 1692803367, period: 3 };
const MARGIN_SECONDS = 30; // between closing and the value, so that a clock that runs behind cannot let a design in after it

export const closesAt = (world, epoch) => world.started_at + epoch * world.epoch_seconds;
export const roundOf = (world, epoch) => Math.ceil((closesAt(world, epoch) + MARGIN_SECONDS - DRAND.genesis) / DRAND.period) + 1;
