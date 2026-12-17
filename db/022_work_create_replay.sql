-- Same form UUID, same author and payload: acknowledge the existing creation.
-- No new records, no extra audit event, no resetting performer state.
BEGIN;
create function brief.create_project_replay(o uuid,d uuid,p uuid,n text,descr text,due timestamptz)
returns uuid language plpgsql security definer set search_path='' as $$
declare existing brief.projects%rowtype;
begin
 if not brief.verified_identity() or not brief.can_manage_direction(o,d) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if p is null or n is null or length(btrim(n)) not between 2 and 150
   or length(coalesce(descr,''))>500 or (due is not null and not isfinite(due)) then
   raise exception 'invalid project';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('work/project/'||o::text||'/'||p::text,0));
 select * into existing from brief.projects v where v.org_id=o and v.id=p;
 if not found then return brief.create_project_details(o,d,p,n,descr,due); end if;
 if not exists(select 1 from brief.audit_events a where a.org_id=o and a.object_id=p
   and a.action='project.create' and a.actor_id=auth.uid()) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if (existing.direction_id,existing.title,existing.description,existing.due_at)
   is distinct from (d,btrim(n),coalesce(descr,''),due) then
   raise exception 'creation conflict' using errcode='40001';
 end if;
 return p;
end$$;

create function brief.create_task_replay(o uuid,p uuid,t uuid,n text,descr text,due timestamptz,assignees uuid[])
returns uuid language plpgsql security definer set search_path='' as $$
declare d uuid; existing brief.tasks%rowtype; saved uuid[]; requested uuid[];
begin
 select direction_id into d from brief.projects where org_id=o and id=p;
 if not found or not brief.verified_identity() or not brief.can_manage_direction(o,d) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 if t is null or n is null or length(btrim(n)) not between 2 and 150
   or length(coalesce(descr,''))>8000 or (due is not null and not isfinite(due))
   or coalesce(cardinality(assignees),0) not between 1 and 30
   or array_ndims(assignees)<>1 or array_position(assignees,null) is not null
   or (select count(distinct u) from unnest(assignees) u)<>cardinality(assignees) then
   raise exception 'invalid task';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('work/task/'||o::text||'/'||t::text,0));
 select * into existing from brief.tasks v where v.org_id=o and v.id=t;
 if not found then return brief.create_task(o,p,t,n,descr,due,assignees); end if;
 if existing.created_by<>auth.uid() then raise exception 'forbidden' using errcode='42501'; end if;
 select array_agg(a.user_id order by a.user_id) into saved
   from brief.task_assignees a where a.org_id=o and a.task_id=t;
 select array_agg(u order by u) into requested from unnest(assignees) u;
 if (existing.project_id,existing.title,existing.description,existing.due_at,saved)
   is distinct from (p,btrim(n),coalesce(descr,''),due,requested) then
   raise exception 'creation conflict' using errcode='40001';
 end if;
 return t;
end$$;
revoke all on function brief.create_project_replay(uuid,uuid,uuid,text,text,timestamptz),
 brief.create_task_replay(uuid,uuid,uuid,text,text,timestamptz,uuid[]) from public;
grant execute on function brief.create_project_replay(uuid,uuid,uuid,text,text,timestamptz),
 brief.create_task_replay(uuid,uuid,uuid,text,text,timestamptz,uuid[]) to authenticated;
COMMIT;
