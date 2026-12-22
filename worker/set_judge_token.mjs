// Creates a new judge token and stores it as JUDGE_TOKEN in the Worker and in the
// GitHub repository that runs the judge. The token is never printed or written to disk.
// Run it again to replace the token.
//   node worker/set_judge_token.mjs OWNER/REPO
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const repo = process.argv[2] ?? "";
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error("usage: node worker/set_judge_token.mjs OWNER/REPO");
  process.exit(2);
}
const token = randomBytes(32).toString("hex");
for (const command of [
  "npx --yes wrangler@4 secret put JUDGE_TOKEN",
  `gh secret set JUDGE_TOKEN --repo ${repo}`,
]) {
  // The token goes through stdin: arguments are visible to other processes.
  const { status } = spawnSync(command, {
    shell: true, // npx is a .cmd file on Windows
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    input: token,
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (status !== 0) {
    console.error(`failed: ${command}\nThe two copies may now differ. Fix the cause and run this again.`);
    process.exit(1);
  }
}
