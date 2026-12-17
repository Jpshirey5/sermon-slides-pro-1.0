-- Single-plan pricing: campuses are effectively unlimited. The old cap was 5; this raises it
-- to 100 as a safety rail against runaway scripts. Only loosens a limit.
create or replace function public.enforce_campus_rules()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  account_plan_tier text;
  campus_count integer;
begin
  new.name := btrim(new.name);

  if new.name = '' then
    raise exception 'Campus name is required'
      using errcode = 'P0001';
  end if;

  select coalesce(plan_tier, 'free')
  into account_plan_tier
  from public.accounts
  where id = new.account_id;

  if account_plan_tier <> 'team' then
    raise exception 'Campuses are only available on Enterprise plans'
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    select count(*)
    into campus_count
    from public.campuses
    where account_id = new.account_id;

    if campus_count >= 100 then
      raise exception 'Accounts can have up to 100 campuses'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$function$;
