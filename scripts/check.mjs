// Runs the typecheck, lint and tests side by side, and always finishes all three:
//   node scripts/check.mjs
// CI and the Claude Code Stop hook (.claude/hooks/check-on-stop.mjs) run this same script.
// The build is separate (see .claude/skills/verify/SKILL.md): it is slower, overwrites .next, and
// only one with-mock.mjs can run at a time.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const checks = [
  // --no-install: without node_modules, npx would offer to download an unrelated package named "tsc".
  { name: "typecheck", command: ["npx", "--no-install", "tsc", "--noEmit"] },
  { name: "lint", command: ["npm", "run", "lint"] },
  { name: "tests", command: ["npm", "test"] },
];

function run({ name, command: [bin, ...args] }) {
  return new Promise((resolve) => {
    const start = Date.now();
    let output = "";
    const finish = (ok) => resolve({ name, ok, output, seconds: ((Date.now() - start) / 1000).toFixed(1) });
    const child = spawn(bin, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("error", (err) => {
      output += err.message;
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

const results = await Promise.all(checks.map(run));
const failed = results.filter((result) => !result.ok);

for (const { name, output } of failed) console.log(`--- ${name} ---\n${output.trim()}\n`);
for (const { name, ok, seconds } of results) console.log(`${ok ? "pass" : "FAIL"}  ${name} (${seconds}s)`);
if (failed.length > 0) {
  console.log(`\n${failed.length} of ${results.length} checks failed: ${failed.map((result) => result.name).join(", ")}`);
  process.exitCode = 1;
}
