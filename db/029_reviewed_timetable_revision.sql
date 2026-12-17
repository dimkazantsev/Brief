-- Reject an outdated reviewed snapshot under the same lock as the existing import.
BEGIN;
create function brief.timetable_revision(o uuid,g text,w date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare fingerprint text; active_count bigint;
begin
 if not brief.verified_identity() or not brief.can_moderate(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if g is null or length(btrim(g)) not between 1 and 80 or w is null
   or not isfinite(w) or extract(isodow from w)<>1
   or w<date '2000-01-01' or w>date '2100-01-01' then
   raise exception 'invalid timetable scope';
 end if;
 select encode(sha256(convert_to(coalesce(jsonb_agg(t.id order by t.id),'[]'::jsonb)::text,'UTF8')),'hex'),count(*)
 into fingerprint,active_count from brief.group_timetable t
 where t.org_id=o and t.group_name=btrim(g) and t.campus_week=w and t.active;
 return jsonb_build_object('revision',fingerprint,'active',active_count);
end$$;
create function brief.import_group_timetable_reviewed(o uuid,g text,w date,entries jsonb,expected text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior jsonb;
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if expected is null or expected !~ '^[0-9a-f]{64}$'
   or g is null or length(btrim(g)) not between 1 and 80 or w is null or not isfinite(w) then
   raise exception 'invalid timetable revision';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(o::text||'/'||btrim(g)||'/'||w::text,0));
 prior:=brief.timetable_revision(o,g,w);
 if prior->>'revision'<>expected then
   raise exception 'timetable changed since review' using errcode='40001';
 end if;
 return brief.import_group_timetable(o,g,w,entries);
end$$;
revoke all on function brief.timetable_revision(uuid,text,date),brief.import_group_timetable_reviewed(uuid,text,date,jsonb,text) from public;
grant execute on function brief.timetable_revision(uuid,text,date),brief.import_group_timetable_reviewed(uuid,text,date,jsonb,text) to authenticated;
COMMIT;
