// Local stand-in for Supabase (PostgREST), Resend and the Claude API, on 127.0.0.1 only.
// Used by the tests, the CI build and scripts/with-mock.mjs, so none of them can touch production.
// It supports just the queries this app makes; an unknown filter fails loudly.
import fs from "node:fs";
import http from "node:http";

const feeds = JSON.parse(fs.readFileSync(new URL("../lib/feeds.json", import.meta.url), "utf8"));

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (daysAgo) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);

function fakeBrief(daysAgo, sourceNames) {
  const date = day(daysAgo);
  const source = (name, i) => ({
    title: `${name} sample story ${i}`,
    url: `https://example.com/${date}/${encodeURIComponent(name)}/${i}`,
    sourceName: name,
    domain: feeds.find((feed) => feed.name === name)?.domain ?? "reddit.com",
    publishedAt: `${date}T06:00:00.000Z`,
  });
  const sources = sourceNames.flatMap((name) => [1, 2, 3].map((i) => source(name, i)));
  const paragraphs = [0, 1, 2].map((i) => ({
    text: `Sample paragraph ${i + 1} for ${date}. Example Corp ships a new product and the market reacts.`,
    keywords: [{ keyword: "example corp", url: sources[i].url }],
  }));
  return {
    id: `brief-${date}`,
    date,
    title: `Sample Brief For ${date}`,
    summary: paragraphs.map((p) => p.text).join("\n\n"),
    paragraphs,
    sources,
    created_at: `${date}T08:05:00.000Z`,
  };
}

/** Today's brief, yesterday's, and an older one that still has Reddit sources. */
export function sampleBriefs() {
  const names = feeds.map((feed) => feed.name);
  return [fakeBrief(0, names), fakeBrief(1, names), fakeBrief(40, ["r/technology", ...names])];
}

function matches(row, column, expression) {
  if (expression.startsWith("not.")) return !matches(row, column, expression.slice(4));
  const dot = expression.indexOf(".");
  const operator = expression.slice(0, dot);
  const operand = expression.slice(dot + 1);
  const value = row[column] ?? null;
  if (operator === "is" && operand === "null") return value === null;
  if (operator === "eq") return value !== null && String(value) === operand;
  if (operator === "lt") return value !== null && String(value) < operand;
  throw new Error(`mock-services: unsupported filter ${column}=${expression}`);
}

const NOT_FILTERS = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

function selectRows(rows, params) {
  let result = rows;
  for (const [key, value] of params) {
    if (NOT_FILTERS.has(key)) continue;
    if (key === "or") {
      const options = value.slice(1, -1).split(",").map((o) => [o.slice(0, o.indexOf(".")), o.slice(o.indexOf(".") + 1)]);
      result = result.filter((row) => options.some(([column, expression]) => matches(row, column, expression)));
    } else {
      result = result.filter((row) => matches(row, key, value));
    }
  }
  const [column, direction] = (params.get("order") ?? "").split(",")[0].split(".");
  if (column) {
    const sign = direction === "desc" ? -1 : 1;
    result = [...result].sort((a, b) => sign * String(a[column] ?? "").localeCompare(String(b[column] ?? "")));
  }
  const offset = Number(params.get("offset") ?? 0);
  return result.slice(offset, offset + Math.min(Number(params.get("limit") ?? 1000), 1000));
}

function handleDatabase(state, request, url, body) {
  const table = url.pathname.replace("/rest/v1/", "");
  const rows = state.tables[table];
  if (!rows) return [404, { code: "PGRST205", message: `mock-services: no table ${table}` }];
  if (state.brokenTables.has(table)) return [500, { message: "mock database failure" }];
  if (request.method === "GET") return [200, selectRows(rows, url.searchParams)];
  if (request.method === "PATCH") {
    const updated = selectRows(rows, url.searchParams);
    for (const row of updated) Object.assign(row, body);
    return [200, updated];
  }
  if (request.method === "POST") {
    const conflict = url.searchParams.get("on_conflict");
    const existing = conflict && rows.find((row) => row[conflict] === body[conflict]);
    if (existing) Object.assign(existing, body);
    else rows.push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), subscribed_at: new Date().toISOString(), ...body });
    return [201, existing ? [existing] : [rows[rows.length - 1]]];
  }
  return [405, { message: "mock-services: unsupported method" }];
}

/**
 * Recipients choose the outcome: reject* gets a 422, down* a 500, and flaky* is accepted but answers
 * 500 the first time (like a lost response). Everyone else succeeds. Nothing is ever sent.
 */
function handleEmail(state, request, email) {
  const to = email.to[0];
  const key = request.headers["idempotency-key"];
  if (to.startsWith("reject")) return [422, { statusCode: 422, name: "validation_error", message: "rejected by mock" }];
  if (to.startsWith("down")) return [500, { statusCode: 500, name: "application_error", message: "mock outage" }];
  if (key && state.emails.some((sent) => sent.key === key)) return [200, { id: `mock-${key}` }];
  state.emails.push({ to, subject: email.subject, html: email.html, key });
  if (to.startsWith("flaky")) return [500, { statusCode: 500, name: "application_error", message: "lost response" }];
  return [200, { id: `mock-${state.emails.length}` }];
}

function handleClaude(state, body) {
  if (state.claudeDown) return [400, { type: "error", error: { type: "invalid_request_error", message: "mock Claude failure" } }];
  const urls = [...body.messages[0].content.matchAll(/^- .*: (https?:\S+)$/gm)].map((m) => m[1]);
  const paragraphs = [0, 1, 2].map((i) => ({
    text: `Mock paragraph ${i + 1}. Example Corp ships a new product and the market reacts.`,
    keywords: urls[i] ? [{ keyword: "example corp", url: urls[i] }] : [],
  }));
  return [
    200,
    {
      id: "msg_mock",
      type: "message",
      role: "assistant",
      model: body.model,
      content: [{ type: "text", text: JSON.stringify({ title: "Mock Brief Of The Day", paragraphs }) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  ];
}

/** Starts the fake services. Tests read and change `state` directly. */
export async function startMockServices({ port = 0, briefs = [], subscribers = [] } = {}) {
  const state = {
    tables: { daily_briefs: briefs, email_subscribers: subscribers },
    /** @type {Set<string>} */
    brokenTables: new Set(),
    /** Accept database requests but never answer them. */
    databaseStalled: false,
    claudeDown: false,
    /** @type {{ to: string; subject: string; html: string; key: string | undefined }[]} */
    emails: [],
  };
  const server = http.createServer(async (request, response) => {
    let reply;
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = text ? JSON.parse(text) : null;
      if (url.pathname.startsWith("/rest/v1/") && state.databaseStalled) return;
      if (url.pathname.startsWith("/rest/v1/")) reply = handleDatabase(state, request, url, body);
      else if (url.pathname === "/emails" && request.method === "GET") reply = [200, state.emails];
      else if (url.pathname === "/emails") reply = handleEmail(state, request, body);
      else if (url.pathname === "/v1/messages") reply = handleClaude(state, body);
      else reply = [404, { message: `mock-services: no route ${url.pathname}` }];
    } catch (err) {
      reply = [500, { message: String(err) }];
    }
    response.writeHead(reply[0], { "Content-Type": "application/json" });
    response.end(JSON.stringify(reply[1]));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}`;
  return { url, state, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Environment that points the app at the fake services, with fake keys. */
export function mockEnv(url) {
  return {
    NEXT_PUBLIC_SUPABASE_URL: url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "mock-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "mock-service-key",
    ANTHROPIC_API_KEY: "mock-anthropic-key",
    ANTHROPIC_BASE_URL: url,
    RESEND_API_KEY: "re_mock",
    RESEND_BASE_URL: url,
    CRON_SECRET: "local-test-cron-secret",
    OWNER_EMAIL: "owner@example.com",
  };
}
