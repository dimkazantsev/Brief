-- Reviewed weekly snapshots from the public AltSU timetable. No student portal.
BEGIN;
create table brief.group_timetable(
 org_id uuid not null references brief.organizations,
 id uuid not null default gen_random_uuid(),
 group_name text not null check(length(group_name) between 1 and 80),
 campus_week date not null,
 starts_at timestamptz not null,
 ends_at timestamptz not null check(ends_at>starts_at),
 title text not null check(length(title) between 2 and 150),
 location text not null check(length(location)<=150),
 active boolean not null default true,
 primary key(org_id,id),
 unique(org_id,group_name,campus_week,starts_at,ends_at,title,location)
);
alter table brief.group_timetable enable row level security;
revoke all on brief.group_timetable from public,authenticated;
create index group_timetable_visible on brief.group_timetable(org_id,group_name,starts_at,id) where active;
create function brief.import_group_timetable(o uuid,g text,w date,entries jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare normalized jsonb; added integer; retired integer;
begin
 if not brief.verified_identity() or not brief.can_moderate(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if g is null or length(btrim(g)) not between 1 and 80 or w is null or not isfinite(w)
   or extract(isodow from w)<>1 or w<date '2000-01-01' or w>date '2100-01-01'
   or entries is null or jsonb_typeof(entries)<>'array' then raise exception 'invalid timetable'; end if;
 if jsonb_array_length(entries) not between 1 and 40 then raise exception 'invalid timetable size'; end if;
 if exists(select 1 from jsonb_to_recordset(entries) x(day integer,"start" text,"end" text,title text,location text)
   where day is null or day not between 1 and 7 or "start" is null or "end" is null
   or "start" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or "end" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   or "end"<="start" or title is null or length(btrim(title)) not between 2 and 150
   or location is null or length(location)>150) then raise exception 'invalid lesson'; end if;
 select jsonb_agg(jsonb_build_object('starts_at',((w+(x.day-1))+x."start"::time) at time zone 'Asia/Barnaul',
  'ends_at',((w+(x.day-1))+x."end"::time) at time zone 'Asia/Barnaul','title',btrim(x.title),'location',btrim(x.location)))
  into normalized from jsonb_to_recordset(entries) x(day integer,"start" text,"end" text,title text,location text);
 if (select count(distinct x) from jsonb_array_elements(normalized) x)<>jsonb_array_length(entries)
   then raise exception 'duplicate lesson'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(o::text||'/'||btrim(g)||'/'||w::text,0));
 insert into brief.group_timetable(org_id,group_name,campus_week,starts_at,ends_at,title,location)
   select o,btrim(g),w,x.starts_at,x.ends_at,x.title,x.location
   from jsonb_to_recordset(normalized) x(starts_at timestamptz,ends_at timestamptz,title text,location text)
   on conflict(org_id,group_name,campus_week,starts_at,ends_at,title,location)
   do update set active=true where not group_timetable.active;
 get diagnostics added=row_count;
 update brief.group_timetable t set active=false
   where t.org_id=o and t.group_name=btrim(g) and t.campus_week=w and t.active
   and not exists(select 1 from jsonb_to_recordset(normalized) x(starts_at timestamptz,ends_at timestamptz,title text,location text)
      where (x.starts_at,x.ends_at,x.title,x.location)=(t.starts_at,t.ends_at,t.title,t.location));
 get diagnostics retired=row_count;
 if added+retired>0 then
   insert into brief.audit_events(org_id,actor_id,action,object_id)
     values(o,auth.uid(),'timetable.import',md5(o::text||'/'||btrim(g)||'/'||w::text)::uuid);
 end if;
 return jsonb_build_object('active',jsonb_array_length(entries),'activated',added,'retired',retired);
end$$;
create function brief.group_timetable_page(o uuid,window_start timestamptz,window_end timestamptz,after_id uuid default null,page_size int default 20)
returns table(id uuid,title text,location text,starts_at timestamptz,ends_at timestamptz,group_name text)
language plpgsql stable security definer set search_path='' as $$
declare own_group text;
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if window_start is null or window_end is null or not isfinite(window_start) or not isfinite(window_end)
   or window_end<=window_start or window_end-window_start>interval '8 days' then raise exception 'invalid range'; end if;
 select btrim(d.group_name) into own_group from brief.member_details d
   join brief.members m on (m.org_id,m.user_id)=(d.org_id,d.user_id)
   where d.org_id=o and d.user_id=auth.uid() and m.state='active' and m.role<>'external';
 if after_id is not null and not exists(select 1 from brief.group_timetable t
   where t.org_id=o and t.group_name=own_group and t.id=after_id
   and t.starts_at>=window_start and t.starts_at<window_end) then raise exception 'invalid cursor'; end if;
 return query select t.id,t.title,t.location,t.starts_at,t.ends_at,t.group_name
   from brief.group_timetable t where t.org_id=o and t.group_name=own_group and t.active
   and t.starts_at>=window_start and t.starts_at<window_end and (after_id is null or t.id>after_id)
   order by t.id limit least(20,greatest(1,coalesce(page_size,20)));
end$$;
revoke all on function brief.import_group_timetable(uuid,text,date,jsonb),brief.group_timetable_page(uuid,timestamptz,timestamptz,uuid,int) from public;
grant execute on function brief.import_group_timetable(uuid,text,date,jsonb),brief.group_timetable_page(uuid,timestamptz,timestamptz,uuid,int) to authenticated;
COMMIT;
