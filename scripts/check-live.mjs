// Read-only check of the live site: today's brief exists, has 3 paragraphs and includes every feed.
//   node scripts/check-live.mjs [YYYY-MM-DD]
// Exits 1 on any problem. The cron runs at 08:00 UTC, so check today's brief after 08:15 UTC.
import fs from "node:fs";

const date = process.argv[2] ?? new Date().toISOString().slice(0, 10);
const expected = JSON.parse(fs.readFileSync(new URL("../lib/feeds.json", import.meta.url), "utf8")).map((f) => f.name);

const response = await fetch(`https://www.noisebrief.com/api/brief/${date}`, { signal: AbortSignal.timeout(15_000) });
if (!response.ok) {
  console.error(`${date}: no brief (HTTP ${response.status})`);
  process.exit(1);
}
const brief = await response.json();
const counts = {};
for (const { sourceName } of brief.sources) counts[sourceName] = (counts[sourceName] ?? 0) + 1;
const missing = expected.filter((name) => !counts[name]);

console.log(`${date}: "${brief.title}", stored ${brief.generatedAt}`);
console.log(`Paragraphs: ${brief.paragraphs.length} (expected 3)`);
console.log("Items per source:", counts);
console.log(missing.length ? `MISSING: ${missing.join(", ")}` : "Every expected source is present.");
if (missing.length || brief.paragraphs.length !== 3) process.exitCode = 1;
