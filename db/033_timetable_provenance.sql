-- Last accepted weekly snapshot provenance. A failed or incomplete source never
-- advances it. Caller-supplied source is a declaration, not a signed attestation.
BEGIN;
create table brief.timetable_snapshot_provenance(
 org_id uuid not null references brief.organizations,
 group_name text not null check(length(group_name) between 1 and 80),
 campus_week date not null,
 revision text not null check(revision ~ '^[0-9a-f]{64}$'),
 source text,
 method text not null check(method in ('manual','reviewed','direct','apify','synthetic')),
 checked_at timestamptz not null,
 primary key(org_id,group_name,campus_week)
);
alter table brief.timetable_snapshot_provenance enable row level security;
revoke all on brief.timetable_snapshot_provenance from public,authenticated;

create function brief.record_timetable_provenance(o uuid,g text,w date,s text,m text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb; recorded timestamptz:=clock_timestamp();
begin
 r:=brief.timetable_revision(o,g,w);
 if m is null or m not in ('manual','reviewed','direct','apify','synthetic')
   or (s is not null and s !~ '^https://www[.]asu[.]ru/timetable/students/[1-9][0-9]{0,4}/([1-9][0-9]{0,11})/[?]file=\1[.]ics$')
   or (m in ('direct','apify','synthetic') and s is null) then
   raise exception 'invalid provenance';
 end if;
 insert into brief.timetable_snapshot_provenance(org_id,group_name,campus_week,revision,source,method,checked_at)
 values(o,btrim(g),w,r->>'revision',s,m,recorded)
 on conflict(org_id,group_name,campus_week) do update
 set revision=excluded.revision,source=excluded.source,method=excluded.method,checked_at=excluded.checked_at;
 return jsonb_build_object('source',s,'method',m,'checked_at',recorded);
end$$;

create function brief.import_group_timetable_tracked(o uuid,g text,w date,entries jsonb,expected text,s text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare imported jsonb;
begin
 if expected is null then imported:=brief.import_group_timetable(o,g,w,entries);
 else imported:=brief.import_group_timetable_reviewed(o,g,w,entries,expected); end if;
 return imported||jsonb_build_object('provenance',brief.record_timetable_provenance(o,g,w,s,
   case when expected is null then 'manual' else 'reviewed' end));
end$$;

create function brief.refresh_group_timetable_tracked(o uuid,g text,w date,entries jsonb,s text,m text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if m is null or m not in ('direct','apify','synthetic') then raise exception 'invalid source method'; end if;
 result:=brief.refresh_group_timetable_additive(o,g,w,entries);
 if result->>'status' in ('updated','unchanged') then
   result:=result||jsonb_build_object('provenance',brief.record_timetable_provenance(o,g,w,s,m));
 end if;
 return result;
end$$;

create function brief.timetable_last_provenance(o uuid,g text,w date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r jsonb; result jsonb;
begin
 r:=brief.timetable_revision(o,g,w);
 select jsonb_build_object('source',p.source,'method',p.method,'checked_at',p.checked_at) into result
 from brief.timetable_snapshot_provenance p
 where p.org_id=o and p.group_name=btrim(g) and p.campus_week=w and p.revision=r->>'revision';
 return result;
end$$;
revoke all on function brief.record_timetable_provenance(uuid,text,date,text,text),brief.import_group_timetable_tracked(uuid,text,date,jsonb,text,text),brief.refresh_group_timetable_tracked(uuid,text,date,jsonb,text,text),brief.timetable_last_provenance(uuid,text,date) from public,authenticated;
grant execute on function brief.import_group_timetable_tracked(uuid,text,date,jsonb,text,text),brief.refresh_group_timetable_tracked(uuid,text,date,jsonb,text,text),brief.timetable_last_provenance(uuid,text,date) to authenticated;
COMMIT;
