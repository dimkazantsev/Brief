-- Project metadata and access-scoped summary. Preserve old RPC signatures.
BEGIN;
alter table brief.projects
  add column description text not null default '' check(length(description)<=500),
  add column due_at timestamptz check(due_at is null or isfinite(due_at));

create function brief.create_project_details(o uuid,d uuid,p uuid,n text,descr text,due timestamptz)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  if not brief.can_manage_direction(o,d) then raise exception 'forbidden' using errcode='42501';end if;
  if length(coalesce(descr,''))>500 or (due is not null and not isfinite(due)) then
    raise exception 'invalid project metadata';
  end if;
  perform brief.create_project(o,d,p,n);
  update brief.projects set description=coalesce(descr,''),due_at=due where org_id=o and id=p;
  return p;
end$$;

create function brief.project_summary_page(o uuid,after_id uuid default null,page_size int default 40)
returns table(id uuid,direction_id uuid,title text,can_manage boolean,description text,due_at timestamptz,visible_tasks bigint,visible_done bigint)
language plpgsql stable security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.is_internal(o) then raise exception 'forbidden' using errcode='42501';end if;
  return query
  with selected as materialized (
    select pp.id,pp.direction_id,pp.title,pp.can_manage
      from brief.project_page(o,after_id,least(40,greatest(1,coalesce(page_size,40)))) pp
  ), counts as (
    select t.project_id,count(*) as total,count(*) filter(where t.state='done') as done
    from brief.tasks t join selected s on s.id=t.project_id
    where t.org_id=o and brief.can_read_task(o,t.id)
    group by t.project_id
  )
  select s.id,s.direction_id,s.title,s.can_manage,p.description,p.due_at,
    coalesce(c.total,0::bigint),coalesce(c.done,0::bigint)
  from selected s join brief.projects p on p.org_id=o and p.id=s.id
  left join counts c on c.project_id=s.id order by s.id;
end$$;
revoke all on function brief.create_project_details(uuid,uuid,uuid,text,text,timestamptz),brief.project_summary_page(uuid,uuid,int) from public;
grant execute on function brief.create_project_details(uuid,uuid,uuid,text,text,timestamptz),brief.project_summary_page(uuid,uuid,int) to authenticated;
COMMIT;
