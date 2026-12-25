-- Run in the Supabase SQL editor BEFORE deploying the matching app version.
-- Additive and safe to run more than once; the currently deployed version ignores the column.

-- Date of the last digest claimed for each subscriber. The app sets it right before sending,
-- which stops repeated or overlapping cron runs from emailing the same person twice.
alter table public.email_subscribers add column if not exists last_digest_date date;

-- Make the new column visible to the Data API right away.
notify pgrst, 'reload schema';
