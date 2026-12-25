// One read-only request per feed: status, item count and newest post date. Exits 1 if any feed fails.
import fs from "node:fs";
import Parser from "rss-parser";

const feeds = JSON.parse(fs.readFileSync(new URL("../lib/feeds.json", import.meta.url), "utf8"));
const targets = feeds.flatMap((f) => [
  { name: f.name, url: f.url },
  ...(f.fallbackUrl ? [{ name: `${f.name} (fallback)`, url: f.fallbackUrl }] : []),
]);

const rows = await Promise.all(
  targets.map(async ({ name, url }) => {
    let status = "no response";
    try {
      const response = await fetch(url, { headers: { "User-Agent": "Noisebrief/1.0" }, signal: AbortSignal.timeout(15_000) });
      status = `HTTP ${response.status}`;
      if (!response.ok) return { name, status, items: 0, newest: null };
      const { items } = await new Parser().parseString(await response.text());
      const newest = items.map((i) => i.isoDate).filter(Boolean).sort().at(-1) ?? null;
      return { name, status, items: items.length, newest };
    } catch (err) {
      return { name, status: `${status}, ${err.message}`, items: 0, newest: null };
    }
  })
);
console.table(rows);
if (rows.some((r) => r.items === 0)) process.exitCode = 1;
