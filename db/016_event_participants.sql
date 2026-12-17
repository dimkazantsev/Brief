-- Withdraw without deleting historical registrations; serialize with signup and capacity changes.
BEGIN;
alter table brief.event_signups add column withdrawn_at timestamptz;
create index event_active_participants on brief.event_signups(org_id,event_id,user_id) where withdrawn_at is null;

create or replace function brief.signup_calendar_event(o uuid,e uuid)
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
  if ev.cancelled_at is not null then raise exception 'event cancelled'; end if;
  if exists(select 1 from brief.event_signups s where s.org_id=o and s.event_id=e and s.user_id=actor and s.withdrawn_at is null) then
    return jsonb_build_object('registered',true,'signup_count',ev.signup_count);
  end if;
  if ev.starts_at<=clock_timestamp() then raise exception 'event already started'; end if;
  if ev.capacity is not null and ev.signup_count>=ev.capacity then
    raise exception 'event full' using errcode='23514';
  end if;
  insert into brief.event_signups(org_id,event_id,user_id) values(o,e,actor)
    on conflict(org_id,event_id,user_id) do update set withdrawn_at=null,created_at=clock_timestamp();
  update brief.events v set signup_count=v.signup_count+1
    where v.org_id=o and v.id=e returning v.signup_count into ev.signup_count;
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,actor,'event.signup',e);
  return jsonb_build_object('registered',true,'signup_count',ev.signup_count);
end$$;



create or replace function brief.published_event_page_v2(o uuid,window_start timestamptz,window_end timestamptz,after_id uuid default null,page_size int default 20)
returns table(id uuid,kind text,title text,starts_at timestamptz,ends_at timestamptz,description text,location text,has_announcement boolean,capacity integer,signup_count bigint,registered boolean,can_signup boolean)
language sql stable security definer set search_path='' as $$
  select p.id,p.kind,p.title,p.starts_at,p.ends_at,p.description,p.location,p.has_announcement,
    v.capacity,v.signup_count,s.user_id is not null,
    (v.cancelled_at is null and p.starts_at>statement_timestamp() and exists(
      select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid()
        and m.state='active' and m.role<>'external'))
  from brief.published_event_page(o,window_start,window_end,after_id,page_size) p
  join brief.events v on v.org_id=o and v.id=p.id
  left join brief.event_signups s on s.org_id=o and s.event_id=p.id and s.user_id=auth.uid() and s.withdrawn_at is null
  order by p.id
$$;

create or replace function brief.published_event_page_v3(o uuid,window_start timestamptz,window_end timestamptz,after_id uuid default null,page_size int default 20)
returns table(id uuid,kind text,title text,starts_at timestamptz,ends_at timestamptz,description text,location text,has_announcement boolean,capacity integer,signup_count bigint,registered boolean,can_signup boolean,version bigint,cancelled_at timestamptz)
language sql stable security definer set search_path='' as $$
  select p.id,p.kind,p.title,p.starts_at,p.ends_at,p.description,p.location,p.has_announcement,
    v.capacity,v.signup_count,s.user_id is not null,
    (v.cancelled_at is null and p.starts_at>statement_timestamp() and exists(
      select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid()
        and m.state='active' and m.role<>'external')),v.version,v.cancelled_at
  from brief.published_event_page(o,window_start,window_end,after_id,page_size) p
  join brief.events v on v.org_id=o and v.id=p.id
  left join brief.event_signups s on s.org_id=o and s.event_id=p.id and s.user_id=auth.uid() and s.withdrawn_at is null
  order by p.id
$$;


create function brief.withdraw_calendar_signup(o uuid,e uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); ev brief.events%rowtype;
begin
  if not brief.verified_identity() then raise exception 'forbidden' using errcode='42501'; end if;
  perform 1 from brief.members m where m.org_id=o and m.user_id=actor
    and m.state='active' and m.role<>'external' for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  select * into ev from brief.events v where v.org_id=o and v.id=e and v.published_internal for update;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  if not exists(select 1 from brief.event_signups s where s.org_id=o and s.event_id=e
    and s.user_id=actor and s.withdrawn_at is null) then
    return jsonb_build_object('registered',false,'signup_count',ev.signup_count);
  end if;
  if ev.cancelled_at is not null or ev.starts_at<=clock_timestamp() then raise exception 'event closed'; end if;
  update brief.event_signups s set withdrawn_at=clock_timestamp()
    where s.org_id=o and s.event_id=e and s.user_id=actor and s.withdrawn_at is null;
  update brief.events v set signup_count=v.signup_count-1 where v.org_id=o and v.id=e
    returning v.signup_count into ev.signup_count;
  insert into brief.audit_events(org_id,actor_id,action,object_id) values(o,actor,'event.withdraw',e);
  return jsonb_build_object('registered',false,'signup_count',ev.signup_count);
end$$;

create function brief.event_participant_page(o uuid,e uuid,after_id uuid default null,page_size int default 20)
returns table(user_id uuid,display_name text,registered_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if not exists(select 1 from brief.events v where v.org_id=o and v.id=e and v.published_internal) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if after_id is not null and not exists(select 1 from brief.event_signups s
    where s.org_id=o and s.event_id=e and s.user_id=after_id) then raise exception 'invalid cursor'; end if;
  return query select s.user_id,m.display_name,s.created_at
    from brief.event_signups s join brief.members m on m.org_id=s.org_id and m.user_id=s.user_id
    where s.org_id=o and s.event_id=e and s.withdrawn_at is null
      and (after_id is null or s.user_id>after_id)
    order by s.user_id limit least(20,greatest(1,coalesce(page_size,20)));
end$$;
revoke all on function brief.withdraw_calendar_signup(uuid,uuid),brief.event_participant_page(uuid,uuid,uuid,int) from public;
grant execute on function brief.withdraw_calendar_signup(uuid,uuid),brief.event_participant_page(uuid,uuid,uuid,int) to authenticated;
COMMIT;
