-- Publication receipts are immutable even when a consultation is moved or cancelled.
BEGIN;
create table brief.calendar_publication_receipts(
 org_id uuid not null references brief.organizations,
 kind text not null check(kind in ('event','announcement')),
 object_id uuid not null,
 actor_id uuid not null references auth.users,
 payload_hash bytea not null check(octet_length(payload_hash)=32),
 primary key(org_id,kind,object_id)
);
alter table brief.calendar_publication_receipts enable row level security;
revoke all on brief.calendar_publication_receipts from public,authenticated;

create function brief.publish_calendar_event_v3(o uuid,e uuid,k text,n text,descr text,place text,starts timestamptz,ends timestamptz,places integer default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare receipt brief.calendar_publication_receipts%rowtype; fingerprint bytea;
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then raise exception 'forbidden' using errcode='42501'; end if;
 if e is null or k is null or k not in ('event','consultation') or n is null or length(btrim(n)) not between 2 and 150
   or descr is null or length(descr)>1000 or place is null or length(place)>150
   or starts is null or ends is null or not isfinite(starts) or not isfinite(ends)
   or ends<=starts or ends-starts>interval '24 hours' or (places is not null and places<=0) then raise exception 'invalid event'; end if;
 fingerprint:=sha256(convert_to(jsonb_build_array(k,btrim(n),btrim(descr),btrim(place),extract(epoch from starts),extract(epoch from ends),places)::text,'UTF8'));
 perform pg_advisory_xact_lock(hashtextextended('calendar/event/'||o::text||'/'||e::text,0));
 select * into receipt from brief.calendar_publication_receipts r where (r.org_id,r.kind,r.object_id)=(o,'event',e);
 if found then
   if receipt.actor_id<>auth.uid() then raise exception 'forbidden' using errcode='42501'; end if;
   if receipt.payload_hash<>fingerprint then raise exception 'publication conflict' using errcode='40001'; end if;
   return e;
 end if;
 perform brief.publish_calendar_event_v2(o,e,k,n,descr,place,starts,ends,places);
 insert into brief.calendar_publication_receipts values(o,'event',e,auth.uid(),fingerprint);
 return e;
end$$;

create function brief.publish_announcement_v3(o uuid,a uuid,n text,descr text,recipients uuid[] default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare receipt brief.calendar_publication_receipts%rowtype; fingerprint bytea; normalized uuid[];
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then raise exception 'forbidden' using errcode='42501'; end if;
 if a is null or n is null or length(btrim(n)) not between 2 and 180
   or descr is null or length(btrim(descr)) not between 1 and 2000 then raise exception 'invalid announcement'; end if;
 if recipients is not null then
   if cardinality(recipients) not between 1 and 30 or array_ndims(recipients)<>1 or array_position(recipients,null) is not null
     or (select count(distinct u) from unnest(recipients) u)<>cardinality(recipients) then raise exception 'invalid recipients'; end if;
   select array_agg(u order by u) into normalized from unnest(recipients) u;
 end if;
 fingerprint:=sha256(convert_to(jsonb_build_array(btrim(n),btrim(descr),normalized)::text,'UTF8'));
 perform pg_advisory_xact_lock(hashtextextended('calendar/announcement/'||o::text||'/'||a::text,0));
 select * into receipt from brief.calendar_publication_receipts r where (r.org_id,r.kind,r.object_id)=(o,'announcement',a);
 if found then
   if receipt.actor_id<>auth.uid() then raise exception 'forbidden' using errcode='42501'; end if;
   if receipt.payload_hash<>fingerprint then raise exception 'publication conflict' using errcode='40001'; end if;
   return a;
 end if;
 perform brief.publish_announcement_v2(o,a,n,descr,normalized);
 insert into brief.calendar_publication_receipts values(o,'announcement',a,auth.uid(),fingerprint);
 return a;
end$$;
revoke all on function brief.publish_calendar_event_v3(uuid,uuid,text,text,text,text,timestamptz,timestamptz,int),brief.publish_announcement_v3(uuid,uuid,text,text,uuid[]) from public;
grant execute on function brief.publish_calendar_event_v3(uuid,uuid,text,text,text,text,timestamptz,timestamptz,int),brief.publish_announcement_v3(uuid,uuid,text,text,uuid[]) to authenticated;
COMMIT;
