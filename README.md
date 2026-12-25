<img src="public/logo.png" alt="" width="40" height="40">

# noisebrief.

Today's tech noise. Briefly.

[noisebrief.com](https://noisebrief.com) | a daily one-pager that answers "what happened today in tech?" It pulls from Hacker News, TechCrunch, The Verge, and Wired; summarizes everything with AI into three punchy paragraphs; you can get the daily digest by email every morning. No feeds to manage. Just open it, get briefed, move on.

---

## What it does

- Fetches RSS from Hacker News, TechCrunch, The Verge, and Wired; once per day via cron.
- Summarizes the lot with Claude into a title and 3 paragraphs, deduped against yesterday.
- Sends a daily email digest to confirmed subscribers right after the 8 AM UTC cron job. Signup is double opt-in: a confirmation email first, then a welcome email.

---

## Stack

| Technology      | Purpose                                      |
|-----------------|----------------------------------------------|
| Next.js 16      | App Router, API routes, cron, OG image       |
| TypeScript      | Strict typing across app and API             |
| Tailwind CSS v4 | Styling; design tokens in `app/globals.css`, Syne via next/font, dark/light theme |
| Supabase        | Postgres for briefs, subscribers, cache      |
| Anthropic Claude API | Daily summary (Haiku 5.5, structured outputs) |
| Resend          | Confirmation, welcome, digest and owner alert emails |
| Vercel          | Hosting and cron (daily 8AM UTC)             |
| Upstash Redis   | Rate limiting (subscribe, confirm, unsubscribe) |

---

## How it works

A Vercel cron job runs at 8 AM UTC: it fetches all RSS sources in parallel, dedupes against yesterday’s brief, sends the batch to Claude for one summary call, and stores the result in Supabase. The site serves today’s (or latest) brief via API; users can browse by date and subscribe for the daily digest. The cron then revalidates the cached pages and sends the digest email to all confirmed subscribers. New subscribers confirm via email first, then get a welcome email.

**Feeds.** The list is in [`lib/feeds.json`](lib/feeds.json). Temporary failures (timeouts, 5xx) are retried once, a 404 never, and a 429 only if the wait is short. If hnrss.org fails, Hacker News comes from its official feed. A broken feed never blocks the brief.

**Digest.** Each subscriber is marked as served in the database right before sending, so repeated or overlapping runs don't email anyone twice. If a send definitely fails the mark is removed, and `/api/cron/digest` retries only that person. When the result is unknown, we prefer a missed email over a duplicate.

**Alerts.** `OWNER_EMAIL` gets one short email per run if a feed returned nothing, the brief couldn't be generated or stored, or digest emails failed.

### Why Reddit is not a source

Noisebrief used to read six subreddits over RSS. Reddit announced on September 30, 2026 that it was ending RSS, with no replacement for sites like this one ([TechCrunch](https://techcrunch.com/2026/09/30/reddit-is-killing-rss-feeds-ending-public-api-access-because-of-ai-bots/)). Its feeds have been missing here since November 18, and every feed address tested on December 25, 2026 answered 404. The public API is no alternative: it reportedly stopped taking new requests on October 31, 2026 and closes in March 2027. Bringing Reddit back would need an agreement with Reddit. Older briefs keep their Reddit links.

---

## Running locally

1. Clone the repo.
2. Run `npm install`.
3. Copy `.env.example` to `.env.local` and fill in every value.
4. Run `npm run dev` and open http://localhost:3000.

To try the app without any accounts or keys, use the built-in fake services:

```bash
node scripts/with-mock.mjs npm run build
node scripts/with-mock.mjs npm start -- -p 3005
```

Then open http://localhost:3005. Other checks: `npm test`, `node scripts/check-feeds.mjs` (feed health) and `node scripts/check-live.mjs` (today's live brief).

New files in `supabase/migrations` must be run in the Supabase SQL editor before the matching version is deployed. See [`docs/SECURITY.md`](docs/SECURITY.md) for what is protected and how.

---

## Environment variables

Copy `.env.example` to `.env.local` and fill in the required values.

See [`.env.example`](.env.example) for all variables with descriptions of what each one is for and where to get the credentials.

---

## Built by

Built by [Barış Ermut](https://barisermut.com) | Senior PM learning to ship things with AI.

---

## License

MIT
