# Rules for this repo

Noisebrief is one Next.js 16 app (App Router, TypeScript, npm).

Read `AGENTS.md` only when you set up a Cursor Cloud VM or a local Supabase, or need to know which services and keys a feature uses.

- `node scripts/check.mjs` runs the typecheck, lint and tests. A Stop hook runs it when you finish, if relevant files changed.
- To check a change end to end, use the `verify` skill (`.claude/skills/verify/SKILL.md`).
- Build and start the app through `node scripts/with-mock.mjs <command>`, which uses fake Supabase, Resend and Claude servers. Build through it before starting through it: `NEXT_PUBLIC_*` values are baked into the build, so a normal build reads production. Only one can run at a time.
- The fake database (`scripts/mock-services.mjs`) supports only the filters the app uses. Extend it when you add a new kind of query.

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
