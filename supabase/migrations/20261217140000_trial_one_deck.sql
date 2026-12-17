-- Free trial: one free deck per person, and shorter lifetimes.
--
-- Granted export records outlive the deck (their session is purged), so they now carry the
-- device and network hashes of the session that earned them. trial-parse uses the device hash to
-- stop a visitor who already got a free deck from building another one on the same browser.
-- Deck lifetime drops from 7 to 3 days.

alter table public.trial_emails
  add column if not exists device_hash text,
  add column if not exists ip_hash text;

create index if not exists trial_emails_granted_device_idx
  on public.trial_emails (device_hash)
  where export_granted_at is not null and device_hash is not null;

-- Records that already exist.
update public.trial_emails e
   set device_hash = s.device_hash, ip_hash = s.ip_hash
  from public.trial_sessions s
 where e.session_id = s.id and e.device_hash is null;

-- Decks already made follow the new 3 day lifetime.
update public.trial_sessions set expires_at = least(expires_at, created_at + interval '3 days');
update public.trial_parses set expires_at = least(expires_at, created_at + interval '3 days');

create or replace function public.trial_purge_expired()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  -- Unconfirmed email requests are not needed once they are 3 days old. Emails that
  -- received their free export are kept, to enforce one free download per person.
  delete from public.trial_emails
   where export_granted_at is null and created_at < now() - interval '3 days';
  delete from public.trial_sessions
   where (expires_at < now() and status <> 'claimed')
      or (status = 'claimed' and created_at < now() - interval '30 days');
  get diagnostics v_deleted = row_count;
  delete from public.trial_budget where day < (now() at time zone 'utc')::date - 90;
  return v_deleted;
end;
$$;
