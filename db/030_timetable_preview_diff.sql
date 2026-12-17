-- Compare the fetched week against the published snapshot, without writing.
BEGIN;
create function brief.timetable_preview_diff(o uuid,g text,w date,entries jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare prior jsonb; result jsonb;
begin
 prior:=brief.timetable_revision(o,g,w);
 if entries is null or jsonb_typeof(entries)<>'array' then
   raise exception 'invalid preview';
 end if;
 if jsonb_array_length(entries) not between 1 and 40 then
   raise exception 'invalid preview size';
 end if;
 if exists(select 1 from jsonb_to_recordset(entries) x(day integer,"start" text,"end" text,title text,location text)
   where day is null or day not between 1 and 7 or "start" is null or "end" is null
   or "start" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or "end" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   or "end"<="start" or title is null or length(btrim(title)) not between 2 and 150
   or location is null or length(location)>150) then raise exception 'invalid preview lesson'; end if;
 with incoming as (
   select distinct ((w+(x.day-1))+x."start"::time) at time zone 'Asia/Barnaul' as starts_at,
     ((w+(x.day-1))+x."end"::time) at time zone 'Asia/Barnaul' as ends_at,
     btrim(x.title) as title,btrim(x.location) as location
   from jsonb_to_recordset(entries) x(day integer,"start" text,"end" text,title text,location text)
 ), existing as (
   select t.starts_at,t.ends_at,t.title,t.location from brief.group_timetable t
   where t.org_id=o and t.group_name=btrim(g) and t.campus_week=w and t.active
 ), added as (select * from incoming except select * from existing),
 removed as (select * from existing except select * from incoming),
 retained as (select * from incoming intersect select * from existing)
 select jsonb_build_object('added',(select count(*) from added),'removed',(select count(*) from removed),
   'retained',(select count(*) from retained),'incoming',(select count(*) from incoming))
 into result;
 if (result->>'incoming')::int<>jsonb_array_length(entries) then raise exception 'duplicate preview lesson'; end if;
 return prior||result;
end$$;
revoke all on function brief.timetable_preview_diff(uuid,text,date,jsonb) from public;
grant execute on function brief.timetable_preview_diff(uuid,text,date,jsonb) to authenticated;
COMMIT;
