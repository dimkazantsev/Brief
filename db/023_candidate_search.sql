-- Search the same permission-scoped assignment directory before paging.
BEGIN;
create function brief.assignment_candidates_v2(o uuid,p uuid,after_id uuid default null,page_size int default 40,q text default '')
returns table(user_id uuid,display_name text)
language plpgsql stable security definer set search_path='' as $$
declare d uuid;
begin
  select direction_id into d from brief.projects where org_id=o and id=p;
  if not found or not brief.verified_identity() or not brief.can_manage_direction(o,d) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if q is null or length(q)>100 then raise exception 'invalid search'; end if;
  return query select m.user_id,m.display_name from brief.members m
    where m.org_id=o and m.state='active' and m.role<>'external'
    and (btrim(q)='' or strpos(lower(m.display_name),lower(btrim(q)))>0)
    and (after_id is null or m.user_id>after_id)
    order by m.user_id limit least(40,greatest(1,coalesce(page_size,40)));
end$$;
revoke all on function brief.assignment_candidates_v2(uuid,uuid,uuid,int,text) from public;
grant execute on function brief.assignment_candidates_v2(uuid,uuid,uuid,int,text) to authenticated;
COMMIT;
