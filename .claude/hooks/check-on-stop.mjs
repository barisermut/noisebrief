// Claude Code Stop hook: runs scripts/check.mjs before Claude finishes, but only when a file that
// can affect the checks differs from every version that already passed. Exit 2 sends Claude back to
// work with the failure on stderr. The third failure in a row in a session lets Claude stop, with a
// warning to the user.
// State lives in <git dir>/claude-check, which all worktrees share and git never tracks.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_FAILURES = 3;
/** Shorter than the hook's timeout in settings.json: Claude Code ignores a hook that times out. */
const CHECK_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 6000;

/** Files that can't change the result. Anything not listed here counts, so new kinds of files do too. */
const IRRELEVANT = [/\.md$/, /^docs\//, /^public\//, /^supabase\//, /^\.github\//, /^\.claude\//, /^\.gitignore$/];

function git(cwd, ...args) {
  const { status, stdout } = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return status === 0 ? stdout : null;
}

function locate(dir) {
  const out = dir && git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir");
  if (!out) return null;
  const [root, gitDir] = out.trim().split("\n");
  return { root, gitDir };
}

/** Hashes file contents, so committing or switching to identical code doesn't trigger a new run. */
function fingerprint(root) {
  // Tracked plus untracked files. Ignored ones, such as .env.local, are never listed or read.
  const listed = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
  if (listed === null) throw new Error("git ls-files failed");
  const files = [...new Set(listed.split("\0"))].filter((file) => file && !IRRELEVANT.some((re) => re.test(file)));
  const hash = createHash("sha256");
  for (const file of files.sort()) {
    const full = path.join(root, file);
    // Skips deleted files and nested repositories.
    if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) continue;
    hash.update(`${file}\0`).update(createHash("sha256").update(fs.readFileSync(full)).digest());
  }
  return hash.digest("hex");
}

function runChecks(root) {
  return new Promise((resolve) => {
    let output = "";
    // Its own process group, so a timeout also stops the tests it started.
    const child = spawn(process.execPath, ["scripts/check.mjs"], {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1" },
    });
    const timer = setTimeout(() => {
      output += `\nStopped after ${CHECK_TIMEOUT_MS / 1000}s without finishing.`;
      process.kill(-child.pid, "SIGKILL");
    }, CHECK_TIMEOUT_MS);
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, output: output.trim() });
    });
  });
}

const input = JSON.parse(fs.readFileSync(0, "utf8"));
const project = locate(process.env.CLAUDE_PROJECT_DIR ?? input.cwd);
const current = locate(input.cwd);
// Follow Claude into a worktree of this repository, but not into an unrelated repository.
const { root, gitDir } = current && current.gitDir === project?.gitDir ? current : (project ?? {});
if (!root) throw new Error("not in a git repository");

// A worktree of an older commit may not have the script yet.
if (root !== project.root && !fs.existsSync(path.join(root, "scripts/check.mjs"))) {
  console.log(JSON.stringify({ systemMessage: `Checks skipped: ${root} has no scripts/check.mjs.` }));
  process.exit(0);
}

const passedDir = path.join(gitDir, "claude-check", "passed");
const failuresDir = path.join(gitDir, "claude-check", "failures");
fs.mkdirSync(passedDir, { recursive: true });
fs.mkdirSync(failuresDir, { recursive: true });

const version = fingerprint(root);
const passedFile = path.join(passedDir, version);
const failuresFile = path.join(failuresDir, String(input.session_id).replace(/[^\w-]/g, "_"));

if (fs.existsSync(passedFile)) {
  fs.rmSync(failuresFile, { force: true });
  process.exit(0);
}

const { ok, output } = await runChecks(root);
if (ok) {
  fs.writeFileSync(passedFile, "");
  fs.rmSync(failuresFile, { force: true });
  process.exit(0);
}

const last = fs.existsSync(failuresFile) ? JSON.parse(fs.readFileSync(failuresFile, "utf8")) : { failures: 0 };
// After giving up, only warn while the code stays the same. New edits get a fresh set of attempts.
const startOver = last.failures >= MAX_FAILURES && last.version !== version;
const failures = startOver ? 1 : Math.min(last.failures + 1, MAX_FAILURES);
fs.writeFileSync(failuresFile, JSON.stringify({ failures, version }));
const summary = output.split("\n").at(-1);

if (failures >= MAX_FAILURES) {
  console.log(
    JSON.stringify({
      systemMessage: `WARNING: CHECKS ARE STILL FAILING after ${failures} attempts, so Claude was allowed to stop. ${summary}. Run "node scripts/check.mjs" for details.`,
    }),
  );
  process.exit(0);
}

const shown = output.length > MAX_OUTPUT_CHARS ? `[start cut; run it yourself for everything]\n${output.slice(-MAX_OUTPUT_CHARS)}` : output;
// With empty stdout, Claude Code reads "No such file" on stderr as a missing hook and doesn't block.
console.log(`Checks failed (attempt ${failures} of ${MAX_FAILURES}).`);
console.error(
  `node scripts/check.mjs failed (attempt ${failures} of ${MAX_FAILURES}). Fix the cause without weakening a check. If the failure isn't from your changes, tell the user instead of fixing it.\n\n${shown}`,
);
process.exit(2);
