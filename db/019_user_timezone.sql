-- A private account preference; all stored event instants remain timestamptz.
BEGIN;
create table brief.user_timezone(
 user_id uuid primary key references auth.users,
 zone text not null check(length(zone) between 1 and 100)
);
alter table brief.user_timezone enable row level security;
revoke all on brief.user_timezone from public,authenticated;
create function brief.get_user_timezone(o uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 return jsonb_build_object('zone',(select v.zone from brief.user_timezone v where v.user_id=auth.uid()));
end$$;
create function brief.set_user_timezone(o uuid,z text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if z is null then
   delete from brief.user_timezone v where v.user_id=auth.uid();
 else
   if length(z)>100 or (z<>'UTC' and z !~ '^(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)/[A-Za-z0-9_+/-]+$')
     or not exists(select 1 from pg_catalog.pg_timezone_names p where p.name=z) then
     raise exception 'invalid timezone';
   end if;
   insert into brief.user_timezone(user_id,zone) values(auth.uid(),z)
     on conflict(user_id) do update set zone=excluded.zone;
 end if;
 return jsonb_build_object('zone',z);
end$$;
revoke all on function brief.get_user_timezone(uuid),brief.set_user_timezone(uuid,text) from public;
grant execute on function brief.get_user_timezone(uuid),brief.set_user_timezone(uuid,text) to authenticated;
COMMIT;
