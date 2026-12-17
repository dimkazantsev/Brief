-- Personal in-app reminders. Current event and membership state is the source of truth.
BEGIN;
create table brief.event_reminder_preferences(
 user_id uuid primary key references auth.users,
 minutes integer not null check(minutes in (0,15,60,1440))
);
create table brief.event_reminder_receipts(
 org_id uuid not null,event_id uuid not null,user_id uuid not null,
 event_version bigint not null check(event_version between 1 and 9007199254740991),
 seen_at timestamptz not null default clock_timestamp(),
 primary key(org_id,event_id,user_id,event_version),
 foreign key(org_id,event_id,user_id) references brief.event_signups(org_id,event_id,user_id)
);
alter table brief.event_reminder_preferences enable row level security;
alter table brief.event_reminder_receipts enable row level security;
revoke all on brief.event_reminder_preferences,brief.event_reminder_receipts from public,authenticated;
create index own_active_event_signups on brief.event_signups(org_id,user_id,event_id) where withdrawn_at is null;

create function brief.set_event_reminder_preference(o uuid,minutes integer)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if minutes is null or minutes not in (0,15,60,1440) then raise exception 'invalid reminder preference'; end if;
 insert into brief.event_reminder_preferences(user_id,minutes) values(auth.uid(),minutes)
   on conflict(user_id) do update set minutes=excluded.minutes;
 return jsonb_build_object('minutes',minutes);
end$$;

create function brief.event_reminder_page(o uuid,after_id uuid default null,page_size integer default 20)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); lead integer; items jsonb;
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 select coalesce((select p.minutes from brief.event_reminder_preferences p where p.user_id=actor),60) into lead;
 select coalesce(jsonb_agg(to_jsonb(q) order by q.id),'[]'::jsonb) into items from (
   select e.id,e.title,e.kind,e.starts_at,e.location,e.version
   from brief.events e
   join brief.event_signups s on (s.org_id,s.event_id)=(e.org_id,e.id) and s.user_id=actor and s.withdrawn_at is null
   join brief.members m on (m.org_id,m.user_id)=(s.org_id,s.user_id) and m.state='active' and m.role<>'external'
   where e.org_id=o and e.published_internal and e.cancelled_at is null and lead>0
   and e.starts_at>statement_timestamp() and e.starts_at<=statement_timestamp()+make_interval(mins=>lead)
   and (after_id is null or e.id>after_id)
   and not exists(select 1 from brief.event_reminder_receipts r where (r.org_id,r.event_id,r.user_id,r.event_version)=(o,e.id,actor,e.version))
   order by e.id limit least(20,greatest(1,coalesce(page_size,20)))
 ) q;
 return jsonb_build_object('minutes',lead,'items',items);
end$$;

create function brief.acknowledge_event_reminder(o uuid,e uuid,expected bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); ev brief.events%rowtype; lead integer; seen timestamptz;
begin
 if not brief.verified_identity() then raise exception 'forbidden' using errcode='42501'; end if;
 perform 1 from brief.members m where m.org_id=o and m.user_id=actor and m.state='active' and m.role<>'external' for share;
 if not found then raise exception 'forbidden' using errcode='42501'; end if;
 select * into ev from brief.events v where v.org_id=o and v.id=e and v.published_internal for share;
 if not found then raise exception 'forbidden' using errcode='42501'; end if;
 perform 1 from brief.event_signups s where s.org_id=o and s.event_id=e and s.user_id=actor and s.withdrawn_at is null for share;
 if not found then raise exception 'forbidden' using errcode='42501'; end if;
 if expected is null or expected<>ev.version then raise exception 'stale event' using errcode='40001'; end if;
 if ev.cancelled_at is not null then raise exception 'event cancelled'; end if;
 select r.seen_at into seen from brief.event_reminder_receipts r where (r.org_id,r.event_id,r.user_id,r.event_version)=(o,e,actor,expected);
 if found then return jsonb_build_object('seen_at',seen); end if;
 select coalesce((select p.minutes from brief.event_reminder_preferences p where p.user_id=actor),60) into lead;
 if lead=0 or ev.starts_at<=clock_timestamp() or ev.starts_at>clock_timestamp()+make_interval(mins=>lead) then
   raise exception 'reminder not due';
 end if;
 insert into brief.event_reminder_receipts(org_id,event_id,user_id,event_version)
   values(o,e,actor,expected) on conflict do nothing returning seen_at into seen;
 if found then
   insert into brief.audit_events(org_id,actor_id,action,object_id) values(o,actor,'event.reminder.seen',e);
 else
   select r.seen_at into seen from brief.event_reminder_receipts r where (r.org_id,r.event_id,r.user_id,r.event_version)=(o,e,actor,expected);
 end if;
 return jsonb_build_object('seen_at',seen);
end$$;
revoke all on function brief.set_event_reminder_preference(uuid,integer),brief.event_reminder_page(uuid,uuid,integer),brief.acknowledge_event_reminder(uuid,uuid,bigint) from public;
grant execute on function brief.set_event_reminder_preference(uuid,integer),brief.event_reminder_page(uuid,uuid,integer),brief.acknowledge_event_reminder(uuid,uuid,bigint) to authenticated;
COMMIT;
