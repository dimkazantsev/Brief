-- A moderator may refresh an existing reviewed week without retiring lessons.
-- The same advisory lock covers validation, comparison and insertion.
BEGIN;
create function brief.refresh_group_timetable_additive(o uuid,g text,w date,entries jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare comparison jsonb; imported jsonb;
begin
 if not brief.verified_identity() or not brief.can_moderate(o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if g is null or length(btrim(g)) not between 1 and 80 or w is null or not isfinite(w) then
   raise exception 'invalid timetable scope';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(o::text||'/'||btrim(g)||'/'||w::text,0));
 comparison:=brief.timetable_preview_diff(o,g,w,entries);
 if (comparison->>'active')::int=0 or (comparison->>'removed')::int>0 then
   return comparison||jsonb_build_object('status','requires_review','activated',0,'retired',0);
 end if;
 if (comparison->>'added')::int=0 then
   return comparison||jsonb_build_object('status','unchanged','activated',0,'retired',0);
 end if;
 -- An overlap may be a legitimate split group, but requires explicit review.
 if exists(
   with incoming as (
     select ((w+(x.day-1))+x."start"::time) at time zone 'Asia/Barnaul' as starts_at,
       ((w+(x.day-1))+x."end"::time) at time zone 'Asia/Barnaul' as ends_at,
       btrim(x.title) as title,btrim(x.location) as location
     from jsonb_to_recordset(entries) x(day integer,"start" text,"end" text,title text,location text)
   ), added as (
     select * from incoming except
     select t.starts_at,t.ends_at,t.title,t.location from brief.group_timetable t
     where t.org_id=o and t.group_name=btrim(g) and t.campus_week=w and t.active
   )
   select 1 from added a join incoming b on a.starts_at<b.ends_at and b.starts_at<a.ends_at
   where (a.starts_at,a.ends_at,a.title,a.location)<>(b.starts_at,b.ends_at,b.title,b.location)
 ) then
   return comparison||jsonb_build_object('status','requires_review','activated',0,'retired',0);
 end if;
 imported:=brief.import_group_timetable(o,g,w,entries);
 -- A defensive rollback if any future change violates the additive contract.
 if (imported->>'retired')::int<>0 then raise exception 'unsafe refresh'; end if;
 return comparison||jsonb_build_object('status','updated','activated',imported->'activated','retired',0);
end$$;
revoke all on function brief.refresh_group_timetable_additive(uuid,text,date,jsonb) from public;
grant execute on function brief.refresh_group_timetable_additive(uuid,text,date,jsonb) to authenticated;
COMMIT;
