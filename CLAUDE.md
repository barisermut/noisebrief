@AGENTS.md

# Rules for this repo

To check a change, use the `verify` skill (`.claude/skills/verify/SKILL.md`).

## Safety
- Assume `.env.local` points at production. Never use it to call `/api/cron/*` or `/api/subscribe`, write to Supabase or send email. Run the app through `scripts/with-mock.mjs` instead.
- Merging to `main` deploys. Run new files in `supabase/migrations` on production before merging.

## Cost and data
- Claude is called only by the daily cron: one request for all articles, plus at most one retry. Never per visitor or per article.
- Feeds are fetched only by the cron. Pages and APIs read stored briefs from Supabase, one row per date.
- Reddit is not a source. It shut its RSS feeds down in November 2026 (see README). Don't work around that with proxies, scraping, mirrors or fake browser identities.

## Code
- TypeScript without `any`. Scripts in `scripts/` are plain JS.
- Named exports for components; default exports only where Next.js requires them.
- External calls and database access live in `lib/` or `app/api/`, not in components (the signup form calling our own API is fine).
- Give external calls a timeout and handle their failure. Users see friendly messages, never raw errors.
- API routes validate their input, and cron routes check `isCronAuthorized` before anything else.
- Secrets stay on the server; only `NEXT_PUBLIC_*` values may reach the browser.
- `localStorage` is for user preferences only (currently the theme).
- Tests never call a live service; `lib/test-utils.ts` blocks it.

## UI
- Tailwind v4 with the design tokens in `app/globals.css`; shadcn/ui components in `components/ui`; Lucide icons.
- Syne (via `next/font`) for headings. Dark and light themes both matter.
- Animate only `transform` and `opacity`, and avoid layout shift.
- Each source shows its icon (static files in `public/source-icons`), linked title, source name and age.
