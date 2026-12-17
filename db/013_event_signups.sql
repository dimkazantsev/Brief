-- Event registration, with serialized capacity and no client-side writes.
BEGIN;
alter table brief.events
  add column capacity integer check(capacity>0),
  add column signup_count bigint not null default 0
    check(signup_count>=0 and (capacity is null or signup_count<=capacity));
create table brief.event_signups(
  org_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(org_id,event_id,user_id),
  foreign key(org_id,event_id) references brief.events(org_id,id),
  foreign key(org_id,user_id) references brief.members(org_id,user_id)
);
alter table brief.event_signups enable row level security;
revoke all on brief.event_signups from public,authenticated;

create function brief.publish_calendar_event_v2(o uuid,e uuid,k text,n text,descr text,place text,starts timestamptz,ends timestamptz,places integer default null)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if places is not null and places<=0 then raise exception 'invalid capacity'; end if;
  perform brief.publish_calendar_event(o,e,k,n,descr,place,starts,ends);
  update brief.events set capacity=places where org_id=o and id=e;
  return e;
end$$;

create function brief.signup_calendar_event(o uuid,e uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); ev brief.events%rowtype;
begin
  if not brief.verified_identity() then
    raise exception 'forbidden' using errcode='42501';
  end if;
  perform 1 from brief.members m
    where m.org_id=o and m.user_id=actor and m.state='active' and m.role<>'external'
    for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  select * into ev from brief.events v
    where v.org_id=o and v.id=e and v.published_internal for update;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  if exists(select 1 from brief.event_signups s where s.org_id=o and s.event_id=e and s.user_id=actor) then
    return jsonb_build_object('registered',true,'signup_count',ev.signup_count);
  end if;
  if ev.starts_at<=clock_timestamp() then raise exception 'event already started'; end if;
  if ev.capacity is not null and ev.signup_count>=ev.capacity then
    raise exception 'event full' using errcode='23514';
  end if;
  insert into brief.event_signups(org_id,event_id,user_id) values(o,e,actor);
  update brief.events v set signup_count=v.signup_count+1
    where v.org_id=o and v.id=e returning v.signup_count into ev.signup_count;
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,actor,'event.signup',e);
  return jsonb_build_object('registered',true,'signup_count',ev.signup_count);
end$$;

create function brief.published_event_page_v2(o uuid,window_start timestamptz,window_end timestamptz,after_id uuid default null,page_size int default 20)
returns table(id uuid,kind text,title text,starts_at timestamptz,ends_at timestamptz,description text,location text,has_announcement boolean,capacity integer,signup_count bigint,registered boolean,can_signup boolean)
language sql stable security definer set search_path='' as $$
  select p.id,p.kind,p.title,p.starts_at,p.ends_at,p.description,p.location,p.has_announcement,
    v.capacity,v.signup_count,s.user_id is not null,
    (p.starts_at>statement_timestamp() and exists(
      select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid()
        and m.state='active' and m.role<>'external'))
  from brief.published_event_page(o,window_start,window_end,after_id,page_size) p
  join brief.events v on v.org_id=o and v.id=p.id
  left join brief.event_signups s on s.org_id=o and s.event_id=p.id and s.user_id=auth.uid()
  order by p.id
$$;
revoke all on function brief.publish_calendar_event_v2(uuid,uuid,text,text,text,text,timestamptz,timestamptz,integer),
  brief.signup_calendar_event(uuid,uuid),
  brief.published_event_page_v2(uuid,timestamptz,timestamptz,uuid,int) from public;
grant execute on function brief.publish_calendar_event_v2(uuid,uuid,text,text,text,text,timestamptz,timestamptz,integer),
  brief.signup_calendar_event(uuid,uuid),
  brief.published_event_page_v2(uuid,timestamptz,timestamptz,uuid,int) to authenticated;
COMMIT;
