-- Free trial: let a visitor upload a manuscript and see/edit the full deck with no
-- account. One free download (PowerPoint, PDF or ProPresenter) is granted after a verified email (soft gate);
-- the verified email then pre-fills signup and the held deck is claimed on signup.
--
-- Privacy: only the extracted deck is stored, never the manuscript, HTML or PDF.
-- IP addresses and device ids are stored only as salted hashes.
-- Everything here is written and read by edge functions with the service role.
-- RLS is on with no policies, so anon and signed-in users cannot touch these tables.

create table if not exists public.trial_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  ip_hash text,
  device_hash text,
  status text not null default 'parsed'
    check (status in ('parsed', 'email_verified', 'claimed', 'expired')),
  model_id text,
  prompt_version text,
  tokens_used integer,
  points_detected integer,
  verses_detected integer,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_user_id uuid references auth.users(id) on delete set null
);

alter table public.trial_sessions enable row level security;

create index if not exists idx_trial_sessions_ip on public.trial_sessions (ip_hash, created_at desc);
create index if not exists idx_trial_sessions_device on public.trial_sessions (device_hash, created_at desc);
create index if not exists idx_trial_sessions_expires on public.trial_sessions (expires_at);

-- The held deck (the same formData shape the structured creator saves), for claim on signup.
create table if not exists public.trial_parses (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.trial_sessions(id) on delete cascade,
  title text,
  form_data jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table public.trial_parses enable row level security;

-- One row per email verification. normalized_email is lowercased with Gmail dots and
-- "+tag" aliases removed, so one person cannot mint extra trials from variants.
create table if not exists public.trial_emails (
  id uuid primary key default gen_random_uuid(),
  -- Nullable and set null on delete: the record that an email used its free export must
  -- outlive the short-lived session, or the one-free-download limit would reset.
  session_id uuid references public.trial_sessions(id) on delete set null,
  normalized_email text not null,
  display_email text not null,
  verification_token_hash text,
  verification_sent_at timestamptz,
  verified_at timestamptz,
  export_granted_at timestamptz,
  marketing_consent boolean not null default false,
  consent_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.trial_emails enable row level security;

-- One free export per person.
create unique index if not exists uq_trial_emails_granted
  on public.trial_emails (normalized_email)
  where export_granted_at is not null;
create index if not exists idx_trial_emails_session on public.trial_emails (session_id);
create index if not exists idx_trial_emails_email on public.trial_emails (normalized_email);

-- Global daily budget: how many free parses have started today.
create table if not exists public.trial_budget (
  day date primary key,
  parses integer not null default 0
);

alter table public.trial_budget enable row level security;

-- Atomically reserve one parse against the day's cap. Returns false when the cap is
-- reached. Concurrent calls cannot overshoot because the update is a single statement.
create or replace function public.trial_reserve_parse(p_cap integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_count integer;
begin
  insert into public.trial_budget (day, parses) values (v_day, 0)
    on conflict (day) do nothing;
  update public.trial_budget
     set parses = parses + 1
   where day = v_day and parses < p_cap
  returning parses into v_count;
  return v_count is not null;
end;
$$;

-- Give back a reservation when the parse failed, so a failure does not eat budget.
create or replace function public.trial_release_parse()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.trial_budget
     set parses = greatest(parses - 1, 0)
   where day = (now() at time zone 'utc')::date;
end;
$$;

-- Delete expired trial data. Call from a scheduled job.
create or replace function public.trial_purge_expired()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  -- Unconfirmed email requests are not needed once they are a week old. Emails that
  -- received their free export are kept, to enforce one free download per person.
  delete from public.trial_emails
   where export_granted_at is null and created_at < now() - interval '7 days';
  delete from public.trial_sessions
   where (expires_at < now() and status <> 'claimed')
      or (status = 'claimed' and created_at < now() - interval '30 days');
  get diagnostics v_deleted = row_count;
  delete from public.trial_budget where day < (now() at time zone 'utc')::date - 90;
  return v_deleted;
end;
$$;

-- Only the service role may call these.
revoke all on function public.trial_reserve_parse(integer) from public, anon, authenticated;
revoke all on function public.trial_release_parse() from public, anon, authenticated;
revoke all on function public.trial_purge_expired() from public, anon, authenticated;
grant execute on function public.trial_reserve_parse(integer) to service_role;
grant execute on function public.trial_release_parse() to service_role;
grant execute on function public.trial_purge_expired() to service_role;

-- Delete expired trial data every night. Same pattern as the telemetry cleanup: if pg_cron
-- is unavailable the function still exists and must be scheduled another way.
do $$
begin
  begin
    create extension if not exists pg_cron;
  exception
    when insufficient_privilege or undefined_file or feature_not_supported then
      raise notice 'pg_cron unavailable; trial_purge_expired created without automatic scheduling.';
  end;

  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if not exists (select 1 from cron.job where jobname = 'purge-expired-trials-daily') then
      perform cron.schedule(
        'purge-expired-trials-daily',
        '30 4 * * *',
        $job$select public.trial_purge_expired();$job$
      );
    end if;
  end if;
end;
$$;
