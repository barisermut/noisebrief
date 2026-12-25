---
name: verify
description: Verify Noisebrief end to end without touching production - static checks, the running app, every feed, and a read-only check of the live site. Use before opening a PR, after dependency updates, or when asked whether the site or the daily brief is healthy.
---

# Verify Noisebrief

## Safety rules
- Assume `.env.local` points at PRODUCTION. Never use it to call `/api/cron/daily`, `/api/cron/digest` or `/api/subscribe`, write to Supabase, or send email. Always start the app through `scripts/with-mock.mjs`.
- On the live site, only make GET requests to public pages and the brief APIs.
- Don't print secrets. Don't run production migrations or change Vercel, Cloudflare, Supabase or GitHub settings.
- Only report a check as passed if you ran it. Say what you couldn't test.

## a) Static checks
The first runs the typecheck, lint and tests, and reports all three even if one fails. The two are independent, so run them in parallel:

```bash
node scripts/check.mjs
node scripts/with-mock.mjs npm run build
```

`with-mock.mjs` runs a command against fake Supabase, Resend and Claude servers on 127.0.0.1 and blanks every variable named in the `.env*` files.

## b) The app, without production writes
Build first with the last command above: Next.js bakes `NEXT_PUBLIC_*` values into the build, so a normal build would read production data. Then start it in the background:

```bash
node scripts/with-mock.mjs npm start -- -p 3005
```

The `noisebrief-mock-build-first` configuration in `.claude/launch.json` runs the same command. It doesn't build, so it needs the mock build too.

The fake services run on http://127.0.0.1:54399, and http://127.0.0.1:54399/emails lists the emails the app tried to send. Only one `with-mock.mjs` can run at a time, so stop the app before building again and when you are done.

Check at http://localhost:3005, in a browser:
1. **Home page**: today's sample brief, 3 paragraphs with links, sources. The only console errors are for `/_vercel/*` scripts, which exist only on Vercel.
2. **Date picker**: opens, offers only dates with a brief, and goes to the chosen one.
3. **Past brief**: open the oldest date. It contains Reddit sources, which must still show their name and icon.
4. **Signup form**: button, open form, invalid address (can't submit), success with `new@example.com`, error with `reject@example.com`.
5. **Emails**: `/emails` shows a confirmation for `new@example.com` only. Open its link, confirm, and see "You're in."
6. **Themes**: dark and light, both readable.
7. **375px width**: no sideways scrolling; form, date picker and sources usable.

Then the cron. This fetches the real feeds once, but its database, Claude and email are fake:

```bash
curl -s -H "Authorization: Bearer local-test-cron-secret" http://localhost:3005/api/cron/daily
curl -s -H "Authorization: Bearer local-test-cron-secret" http://localhost:3005/api/cron/digest
```

The first must send the digest. The second must report `sent: 0` and everyone as skipped. Without the header, both must answer 401.

If you want to run the real configuration afterwards, run `npm run build` again.

## c) Feeds

```bash
node scripts/check-feeds.mjs
```

One read-only request per feed in `lib/feeds.json`: status, item count, newest post date. Report all of them.

Reddit is not in the list: its feeds have answered 404 since November 2026. If you are asked to re-check it, send one request to one URL, wait at least 60 seconds before any other, and don't work around its limits.

## d) Live site, read-only

```bash
node scripts/check-live.mjs
```

Run it after 08:15 UTC. It checks that today's brief exists, has 3 paragraphs and includes every expected source, and names any that are missing. Pass a date (`YYYY-MM-DD`) to check another day. The live site runs the deployed version, so report it separately from the branch. A source can also be missing because all its stories were in yesterday's brief; the Vercel logs (`[feed]` and `[sources]` lines) tell the two apart.
