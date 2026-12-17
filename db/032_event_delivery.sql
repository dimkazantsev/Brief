-- Opt-in external reminder transport contract. No external recipients are enabled by default.
BEGIN;
create table brief.event_delivery_opt_in(
 org_id uuid not null,user_id uuid not null,
 primary key(org_id,user_id),
 foreign key(org_id,user_id) references brief.members(org_id,user_id)
);
create table brief.event_delivery_attempts(
 org_id uuid not null,event_id uuid not null,user_id uuid not null,event_version bigint not null,
 delivery_key text not null unique check(delivery_key ~ '^[0-9a-f]{64}$'),
 attempts integer not null check(attempts between 1 and 5),
 lease_until timestamptz not null, delivered_at timestamptz,
 primary key(org_id,event_id,user_id,event_version),
 foreign key(org_id,event_id,user_id) references brief.event_signups(org_id,event_id,user_id)
);
alter table brief.event_delivery_opt_in enable row level security;
alter table brief.event_delivery_attempts enable row level security;
revoke all on brief.event_delivery_opt_in,brief.event_delivery_attempts from public,authenticated;

-- The caller may claim only their own opt-in, current, due reminder.
-- A lease limits concurrent attempts; a stable key permits receiver-side deduplication.
create function brief.claim_event_delivery(o uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); candidate record; k text; lead integer; claimed text;
begin
 if not brief.verified_identity() or not brief.is_internal(o)
    or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if not exists(select 1 from brief.event_delivery_opt_in p where (p.org_id,p.user_id)=(o,actor)) then return null; end if;
 select coalesce((select p.minutes from brief.event_reminder_preferences p where p.user_id=actor),60) into lead;
 if lead=0 then return null; end if;
 select e.id,e.version,e.title,e.starts_at into candidate
 from brief.events e
 join brief.event_signups s on (s.org_id,s.event_id)=(e.org_id,e.id) and s.user_id=actor and s.withdrawn_at is null
 join brief.members m on (m.org_id,m.user_id)=(s.org_id,s.user_id) and m.state='active' and m.role<>'external'
 left join brief.event_delivery_attempts d on (d.org_id,d.event_id,d.user_id,d.event_version)=(e.org_id,e.id,actor,e.version)
 where e.org_id=o and e.published_internal and e.cancelled_at is null
   and e.starts_at>statement_timestamp() and e.starts_at<=statement_timestamp()+make_interval(mins=>lead)
   and (d.delivery_key is null or (d.delivered_at is null and d.lease_until<=statement_timestamp() and d.attempts<5))
 order by e.starts_at,e.id limit 1;
 if not found then return null; end if;
 k:=encode(sha256(convert_to(o::text||'/'||candidate.id::text||'/'||actor::text||'/'||candidate.version::text,'UTF8')),'hex');
 insert into brief.event_delivery_attempts as d(org_id,event_id,user_id,event_version,delivery_key,attempts,lease_until)
 values(o,candidate.id,actor,candidate.version,k,1,clock_timestamp()+interval '30 seconds')
 on conflict(org_id,event_id,user_id,event_version) do update
 set attempts=d.attempts+1,lease_until=clock_timestamp()+interval '30 seconds'
 where d.delivered_at is null and d.lease_until<=clock_timestamp() and d.attempts<5
 returning delivery_key into claimed;
 if claimed is null then return null; end if;
 return jsonb_build_object('key',claimed,'title',candidate.title,'starts_at',candidate.starts_at);
end$$;

-- A transport receipt is independent of the user's explicit in-app read receipt.
create function brief.complete_event_delivery(o uuid,k text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.is_internal(o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if k is null or k !~ '^[0-9a-f]{64}$' then raise exception 'invalid delivery key'; end if;
 update brief.event_delivery_attempts d set delivered_at=coalesce(d.delivered_at,clock_timestamp())
 where d.org_id=o and d.user_id=auth.uid() and d.delivery_key=k;
 return found;
end$$;
revoke all on function brief.claim_event_delivery(uuid),brief.complete_event_delivery(uuid,text) from public;
grant execute on function brief.claim_event_delivery(uuid),brief.complete_event_delivery(uuid,text) to authenticated;
COMMIT;
