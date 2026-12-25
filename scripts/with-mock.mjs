// Runs a command with the app pointed at fake local services instead of .env.local:
//   node scripts/with-mock.mjs npm run build
//   node scripts/with-mock.mjs npm start -- -p 3005
// Always build through this script before starting through it: Next.js bakes NEXT_PUBLIC_* values
// into the build. Rebuild normally afterwards if you want to run the real configuration.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { mockEnv, sampleBriefs, startMockServices } from "./mock-services.mjs";

/** Fixed, because the address is baked into the build and must be the same when the app starts. */
const MOCK_PORT = 54399;

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("Usage: node scripts/with-mock.mjs <command> [args]");
  process.exit(1);
}

// Next.js never overrides a variable that is already set, even to "". Blanking every name found in
// the env files keeps real values out. Only names are read here, never values.
const blank = {};
for (const file of fs.readdirSync(".").filter((f) => f.startsWith(".env"))) {
  for (const [, name] of fs.readFileSync(file, "utf8").matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)) blank[name] = "";
}

const confirmed = { confirmed_at: "2026-01-01T00:00:00Z", unsubscribed_at: null, last_digest_date: null };
const mock = await startMockServices({
  port: MOCK_PORT,
  briefs: sampleBriefs(),
  subscribers: [
    { id: "1", email: "active@example.com", unsubscribe_token: "active-token", subscribed_at: "2026-01-01", ...confirmed },
    { id: "2", email: "pending@example.com", unsubscribe_token: "pending-token", subscribed_at: "2026-01-02", ...confirmed, confirmed_at: null },
  ],
}).catch((err) => {
  console.error(`Can't start the fake services on port ${MOCK_PORT} (is another with-mock.mjs still running?): ${err.message}`);
  process.exit(1);
});
console.log(`Fake Supabase, Resend and Claude on ${mock.url} (captured emails: ${mock.url}/emails)`);

const child = spawn(command, args, {
  stdio: "inherit",
  env: { ...process.env, ...blank, ...mockEnv(mock.url), NEXT_PUBLIC_SITE_URL: "http://localhost:3005" },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (err) => {
  console.error(err.message);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
