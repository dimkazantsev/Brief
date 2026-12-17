-- Minimal assignment directory and task history, both scoped to the caller.
BEGIN;
create index task_audit_page on brief.audit_events(org_id,object_id,created_at desc,id desc)
  where action in ('task.create','task.accept','task.submit','task.decline','task.approve','task.return');

create function brief.task_history(o uuid,t uuid,after_id uuid default null,page_size int default 20)
returns table(id uuid,action text,actor_name text,reason text,created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare cutoff timestamptz;
begin
  if not brief.verified_identity() or not brief.can_read_task(o,t) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if after_id is not null then
    select a.created_at into cutoff from brief.audit_events a
    where a.org_id=o and a.object_id=t and a.id=after_id
      and a.action in ('task.create','task.accept','task.submit','task.decline','task.approve','task.return');
    if not found then raise exception 'invalid cursor'; end if;
  end if;
  return query select a.id,a.action,coalesce(m.display_name,'Участник'),a.reason,a.created_at
  from brief.audit_events a left join brief.members m on (m.org_id,m.user_id)=(a.org_id,a.actor_id)
  where a.org_id=o and a.object_id=t
    and a.action in ('task.create','task.accept','task.submit','task.decline','task.approve','task.return')
    and (after_id is null or (a.created_at,a.id)<(cutoff,after_id))
  order by a.created_at desc,a.id desc limit least(20,greatest(1,coalesce(page_size,20)));
end$$;

create function brief.assignment_candidates(o uuid,p uuid,after_id uuid default null,page_size int default 40)
returns table(user_id uuid,display_name text)
language plpgsql stable security definer set search_path='' as $$
declare d uuid;
begin
  select direction_id into d from brief.projects where org_id=o and id=p;
  if not found or not brief.can_manage_direction(o,d) then raise exception 'forbidden' using errcode='42501';end if;
  return query select m.user_id,m.display_name from brief.members m
    where m.org_id=o and m.state='active' and m.role<>'external'
    and (after_id is null or m.user_id>after_id)
    order by m.user_id limit least(40,greatest(1,coalesce(page_size,40)));
end$$;

create function brief.managed_project_page(o uuid,after_id uuid default null,page_size int default 40)
returns table(id uuid,direction_id uuid,title text,can_manage boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.is_internal(o) then raise exception 'forbidden' using errcode='42501';end if;
  return query select p.id,p.direction_id,p.title,true from brief.projects p
    where p.org_id=o and (after_id is null or p.id>after_id)
    and brief.can_manage_direction(o,p.direction_id)
    order by p.id limit least(40,greatest(1,coalesce(page_size,40)));
end$$;
revoke all on function brief.task_history(uuid,uuid,uuid,int),brief.assignment_candidates(uuid,uuid,uuid,int),brief.managed_project_page(uuid,uuid,int) from public;
grant execute on function brief.task_history(uuid,uuid,uuid,int),brief.assignment_candidates(uuid,uuid,uuid,int),brief.managed_project_page(uuid,uuid,int) to authenticated;
COMMIT;
