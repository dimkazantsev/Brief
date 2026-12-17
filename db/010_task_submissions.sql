-- Immutable snapshots of each performer's submitted result.
-- Existing task_action remains compatible; new submit_result is atomic with it.
BEGIN;
create table brief.task_submissions (
  org_id uuid not null,
  task_id uuid not null,
  submitted_version bigint not null check(submitted_version>1),
  user_id uuid not null,
  result_text text not null check(length(result_text)<=2000),
  links text[] not null check(cardinality(links)<=3),
  created_at timestamptz not null default now(),
  primary key(org_id,task_id,submitted_version),
  foreign key(org_id,task_id,user_id) references brief.task_assignees(org_id,task_id,user_id) on delete cascade
);
alter table brief.task_submissions enable row level security;
revoke all on brief.task_submissions from public,authenticated;

create function brief.submit_result(o uuid,t uuid,expected bigint,result_body text,materials text[])
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved jsonb; link text;
begin
  if not brief.verified_identity() or not brief.is_internal(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if result_body is null or length(result_body)>2000 or materials is null
     or cardinality(materials)>3 or coalesce(array_ndims(materials),1)<>1 then
    raise exception 'invalid result';
  end if;
  foreach link in array materials loop
    if link is null or length(link)>1000
       or link collate "C" !~ '^https://[A-Za-z0-9][A-Za-z0-9.-]*(:443)?([/?#][!-~]*)?$'
       or position(chr(92) in link)>0 then
      raise exception 'invalid external link';
    end if;
  end loop;
  if cardinality(materials)<>(select count(distinct x) from unnest(materials) as u(x)) then
    raise exception 'duplicate link';
  end if;
  saved:=brief.task_action(o,t,expected,'submit',null);
  insert into brief.task_submissions(org_id,task_id,submitted_version,user_id,result_text,links)
    values(o,t,(saved->>'version')::bigint,auth.uid(),btrim(result_body),materials);
  return saved;
end$$;

create function brief.task_result_page(o uuid,t uuid,before_version bigint default null,page_size int default 10)
returns table(submitted_version bigint,actor_name text,result_text text,links text[],created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.can_read_task(o,t) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if before_version is not null and before_version<2 then raise exception 'invalid cursor';end if;
  return query select s.submitted_version,m.display_name,s.result_text,s.links,s.created_at
    from brief.task_submissions s join brief.members m on (m.org_id,m.user_id)=(s.org_id,s.user_id)
    where s.org_id=o and s.task_id=t and (before_version is null or s.submitted_version<before_version)
    order by s.submitted_version desc limit least(10,greatest(1,coalesce(page_size,10)));
end$$;
revoke all on function brief.submit_result(uuid,uuid,bigint,text,text[]),brief.task_result_page(uuid,uuid,bigint,int) from public;
grant execute on function brief.submit_result(uuid,uuid,bigint,text,text[]),brief.task_result_page(uuid,uuid,bigint,int) to authenticated;
COMMIT;
