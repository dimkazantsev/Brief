-- Neon-only migration. Never apply to Supabase or the generic test-auth database.
-- The caller of the projection must already have validated a live provider session.
begin;
do $guard$
begin
  if current_database() not in ('brief_rust04a_qa','brief_qa')
     or to_regclass('neon_auth."user"') is null then
    raise exception 'Neon identity schema required';
  end if;
end $guard$;

create function brief.neon_project_identity(u uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare n integer;
begin
  insert into auth.users as legacy(id,email,email_confirmed_at)
    select m.id,m.email,statement_timestamp()
    from neon_auth."user" m
    where m.id=u and m."emailVerified" is true
      and m.email is not null and length(btrim(m.email))>0
  on conflict(id) do update set
    email=excluded.email,
    email_confirmed_at=case
      when legacy.email=excluded.email and legacy.email_confirmed_at is not null
      then legacy.email_confirmed_at else excluded.email_confirmed_at end;
  get diagnostics n = row_count;
  return n=1;
end $fn$;
revoke all on function brief.neon_project_identity(uuid) from public, authenticated;

-- Preserve the existing foreign keys and membership checks, but a legacy row
-- alone is no longer sufficient. Recheck managed identity on every operation.
create or replace function brief.verified_identity()
returns boolean language sql stable security definer set search_path='' as $fn$
  select exists (
    select 1 from auth.users legacy
    join neon_auth."user" m on m.id=legacy.id
    where legacy.id=auth.uid() and legacy.email_confirmed_at is not null
      and m."emailVerified" is true and m.email is not null
      and length(btrim(m.email))>0 and legacy.email=m.email
  )
$fn$;
revoke all on function brief.verified_identity() from public;
grant execute on function brief.verified_identity() to authenticated;
commit;
