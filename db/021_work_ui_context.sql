-- Filter before paging; keep existing RPCs for backward compatibility.
BEGIN;
create index project_direction_page on brief.projects(org_id,direction_id,id);
create function brief.project_summary_page_v2(o uuid,after_id uuid default null,page_size int default 40,d uuid default null,project_id_filter uuid default null)
returns table(id uuid,direction_id uuid,title text,can_manage boolean,description text,due_at timestamptz,visible_tasks bigint,visible_done bigint)
language plpgsql stable security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.is_internal(o) then raise exception 'forbidden' using errcode='42501';end if;
  return query
  with selected as materialized (
    select pp.id,pp.direction_id,pp.title,brief.can_manage_direction(o,pp.direction_id) as can_manage
      from brief.projects pp where pp.org_id=o
       and (d is null or pp.direction_id=d) and (project_id_filter is null or pp.id=project_id_filter)
       and (after_id is null or pp.id>after_id) and brief.can_read_project(o,pp.id)
      order by pp.id limit least(40,greatest(1,coalesce(page_size,40)))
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

create function brief.filtered_task_page_v2(o uuid,p uuid default null,after_id uuid default null,page_size int default 40,mine boolean default false,wanted brief.task_state default null,review_only boolean default false,task_id_filter uuid default null) returns table(id uuid,project_id uuid,title text,description text,state brief.task_state,due_at timestamptz,version bigint,performers jsonb,can_review boolean) language plpgsql stable security definer set search_path='' as $$begin if not brief.verified_identity() or not brief.is_internal(o) then raise exception 'forbidden' using errcode='42501';end if;return query select q.id,q.project_id,q.title,q.description,q.state,q.due_at,q.version,coalesce((select jsonb_agg(jsonb_build_object('id',a.user_id,'name',m.display_name,'state',a.assignment_state,'reason',a.declined_reason) order by a.user_id) from brief.task_assignees a join brief.members m on (m.org_id,m.user_id)=(a.org_id,a.user_id) where a.org_id=o and a.task_id=q.id),'[]'::jsonb),q.created_by=auth.uid() or brief.can_manage_direction(o,pr.direction_id) from brief.tasks q join brief.projects pr on (pr.org_id,pr.id)=(q.org_id,q.project_id) where q.org_id=o and (task_id_filter is null or q.id=task_id_filter) and (not coalesce(review_only,false) or (q.state='review' and (q.created_by=auth.uid() or brief.can_manage_direction(o,pr.direction_id)))) and (p is null or q.project_id=p) and (wanted is null or q.state=wanted) and (after_id is null or q.id>after_id) and (not coalesce(mine,false) or exists(select 1 from brief.task_assignees x where x.org_id=o and x.task_id=q.id and x.user_id=auth.uid())) and brief.can_read_task(o,q.id) order by q.id limit least(20,greatest(1,coalesce(page_size,10)));end$$;

revoke all on function brief.project_summary_page_v2(uuid,uuid,int,uuid,uuid),brief.filtered_task_page_v2(uuid,uuid,uuid,int,boolean,brief.task_state,boolean,uuid) from public;
grant execute on function brief.project_summary_page_v2(uuid,uuid,int,uuid,uuid),brief.filtered_task_page_v2(uuid,uuid,uuid,int,boolean,brief.task_state,boolean,uuid) to authenticated;
COMMIT;
