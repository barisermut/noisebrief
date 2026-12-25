# Security

## What we protect
- **Subscriber emails** and their status, in the Supabase table `email_subscribers`.
- **Subscriber tokens**: one random token per person. Whoever has it can confirm or unsubscribe that address, nothing else.
- **Secrets**: Supabase service-role key, Resend, Anthropic and Upstash keys, `CRON_SECRET`, `WEBHOOK_SECRET`, `CLOUDFLARE_PROXY_SECRET`. They live in Vercel's environment variables and the owner's `.env.local`, never in git.

Briefs and their sources are public.

## Who can access what

| Who | Can do |
|---|---|
| Anyone | Read briefs. Request a signup, which stays inactive until confirmed by email. |
| Holder of a token link | Confirm or unsubscribe that one address. |
| Public Supabase (anon) key | Read `daily_briefs` only; row-level security blocks everything else. |
| App server (service-role key) | Read and write both tables. |
| Vercel Cron, with `CRON_SECRET` | Start the daily run or the digest. |
| Supabase webhook, with `WEBHOOK_SECRET` | Trigger the "new subscriber" email, which masks the address. |
| Owner | Everything, through the Vercel, Supabase, Resend, Upstash, Cloudflare and GitHub accounts. |

Resend receives subscriber addresses to deliver email. Anthropic receives only public headlines and links.

## Main protections
- Double opt-in, and the signup answer never reveals whether an address is subscribed.
- Confirming and unsubscribing need a click on a button, because mail scanners open links automatically.
- Secrets are compared in constant time (`lib/auth.ts`).
- Cloudflare's visitor IP header is trusted only together with `CLOUDFLARE_PROXY_SECRET`.
- Feed titles are treated as data: escaped in HTML, limited to http(s) links, and Claude may only link to URLs from the feeds.
- Logs mask email addresses.

## Accepted risks
- **Rate limiting is best effort.** Without Upstash it is off. If Redis is down, signup closes, but confirm and unsubscribe carry on without a limit.
- **Until `CLOUDFLARE_PROXY_SECRET` is set,** visitors behind the same Cloudflare address share one signup limit.
- **The Vercel address can be called directly,** skipping Cloudflare. Vercel Cron may need this, and the app has its own checks.
- **Tokens don't expire,** so unsubscribe links in old emails keep working.
- **The content security policy allows inline scripts,** which Next.js and the theme script need.
- **A digest email can be missed.** If we can't tell whether Resend accepted it, we don't send it again.
- **AI text is published without human review.** Automatic checks only catch malformed briefs.

## If a secret leaks
Replace it at the provider, update it in Vercel, redeploy, then revoke the old one. For `CLOUDFLARE_PROXY_SECRET`, change the Cloudflare rule at the same time; a mismatch only brings back the shared limit.

Report problems to briefs@noisebrief.com.
