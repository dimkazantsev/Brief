-- Versioned calendar changes. Receipts and signups are retained on cancellation.
BEGIN;
alter table brief.events add column version bigint not null default 1 check(version between 1 and 9007199254740991),
  add column cancelled_at timestamptz;
create unique index event_current_announcement on brief.events(org_id,announcement_id) where announcement_id is not null;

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
  left join brief.event_signups s on s.org_id=o and s.event_id=p.id and s.user_id=auth.uid()
  order by p.id
$$;

create function brief.published_event_page_v3(o uuid,window_start timestamptz,window_end timestamptz,after_id uuid default null,page_size int default 20)
returns table(id uuid,kind text,title text,starts_at timestamptz,ends_at timestamptz,description text,location text,has_announcement boolean,capacity integer,signup_count bigint,registered boolean,can_signup boolean,version bigint,cancelled_at timestamptz)
language sql stable security definer set search_path='' as $$
  select p.id,p.kind,p.title,p.starts_at,p.ends_at,p.description,p.location,p.has_announcement,
    v.capacity,v.signup_count,s.user_id is not null,
    (v.cancelled_at is null and p.starts_at>statement_timestamp() and exists(
      select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid()
        and m.state='active' and m.role<>'external')),v.version,v.cancelled_at
  from brief.published_event_page(o,window_start,window_end,after_id,page_size) p
  join brief.events v on v.org_id=o and v.id=p.id
  left join brief.event_signups s on s.org_id=o and s.event_id=p.id and s.user_id=auth.uid()
  order by p.id
$$;

create or replace function brief.announcement_page(o uuid,after_id uuid default null,page_size int default 20)
returns table(id uuid,title text,body text,created_at timestamptz,acknowledged_at timestamptz,can_acknowledge boolean,event_start timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare cursor_time timestamptz; actor uuid:=auth.uid(); member_ok boolean;
begin
  if not brief.verified_identity() or not brief.is_internal(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select exists(select 1 from brief.members m where m.org_id=o and m.user_id=actor
    and m.state='active' and m.role<>'external') into member_ok;
  if after_id is not null then
    select a.created_at into cursor_time from brief.announcements a
      where a.org_id=o and a.id=after_id and a.published_internal;
    if not found then raise exception 'invalid cursor'; end if;
  end if;
  return query select a.id,a.title,a.body,a.created_at,r.read_at,member_ok,case when e.cancelled_at is null then e.starts_at else null end
    from brief.announcements a
    left join brief.announcement_reads r on r.org_id=a.org_id and r.announcement_id=a.id and r.user_id=actor
    left join brief.events e on e.org_id=a.org_id and e.announcement_id=a.id and e.published_internal
    where a.org_id=o and a.published_internal
      and (after_id is null or (a.created_at,a.id)<(cursor_time,after_id))
    order by a.created_at desc,a.id desc limit least(20,greatest(1,coalesce(page_size,20)));
end$$;


create function brief.change_calendar_event(o uuid,e uuid,expected bigint,n text,descr text,place text,starts timestamptz,ends timestamptz,places integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ev brief.events%rowtype; new_notice uuid;
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if expected is null or expected<1 or n is null or length(btrim(n)) not between 2 and 150
     or descr is null or length(descr)>1000 or place is null or length(place)>150
     or starts is null or ends is null or not isfinite(starts) or not isfinite(ends)
     or ends<=starts or ends-starts>interval '24 hours' or (places is not null and places<=0) then
    raise exception 'invalid event';
  end if;
  select * into ev from brief.events v where v.org_id=o and v.id=e and v.published_internal for update;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  if ev.version<>expected then raise exception 'stale event' using errcode='40001'; end if;
  if ev.cancelled_at is not null or ev.starts_at<=clock_timestamp() or starts<=clock_timestamp() then
    raise exception 'event already started or cancelled';
  end if;
  if places is not null and places<ev.signup_count then raise exception 'capacity below registrations'; end if;
  if (ev.title,ev.description,ev.location,ev.starts_at,ev.ends_at,ev.capacity)
       is not distinct from (btrim(n),btrim(descr),btrim(place),starts,ends,places) then
    return jsonb_build_object('version',ev.version);
  end if;
  if ev.kind='consultation' then
    -- Do not let a receipt for an old notice count as acknowledgement of the new notice.
    update brief.announcements set published_internal=false where org_id=o and id=ev.announcement_id;
    new_notice:=gen_random_uuid();
    insert into brief.announcements(org_id,id,title,body,published_internal)
      values(o,new_notice,'Изменение консультации: '||btrim(n),btrim(descr)||chr(10)||btrim(place),true);
  end if;
  update brief.events v set title=btrim(n),description=btrim(descr),location=btrim(place),
    starts_at=starts,ends_at=ends,capacity=places,version=v.version+1,announcement_id=new_notice
    where v.org_id=o and v.id=e returning v.version into ev.version;
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,auth.uid(),'event.change',e);
  return jsonb_build_object('version',ev.version);
end$$;

create function brief.cancel_calendar_event(o uuid,e uuid,expected bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ev brief.events%rowtype; new_notice uuid;
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select * into ev from brief.events v where v.org_id=o and v.id=e and v.published_internal for update;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  if expected is null or expected<1 then raise exception 'invalid version'; end if;
  if ev.cancelled_at is not null then
    return jsonb_build_object('version',ev.version,'cancelled_at',ev.cancelled_at);
  end if;
  if ev.version<>expected then raise exception 'stale event' using errcode='40001'; end if;
  if ev.starts_at<=clock_timestamp() then raise exception 'event already started'; end if;
  if ev.kind='consultation' then
    update brief.announcements set published_internal=false where org_id=o and id=ev.announcement_id;
    new_notice:=gen_random_uuid();
    insert into brief.announcements(org_id,id,title,body,published_internal)
      values(o,new_notice,'Отмена консультации: '||ev.title,'Консультация отменена.',true);
  end if;
  update brief.events v set cancelled_at=clock_timestamp(),version=v.version+1,announcement_id=new_notice
    where v.org_id=o and v.id=e returning v.version,v.cancelled_at into ev.version,ev.cancelled_at;
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,auth.uid(),'event.cancel',e);
  return jsonb_build_object('version',ev.version,'cancelled_at',ev.cancelled_at);
end$$;
revoke all on function brief.published_event_page_v3(uuid,timestamptz,timestamptz,uuid,int),
  brief.change_calendar_event(uuid,uuid,bigint,text,text,text,timestamptz,timestamptz,int),
  brief.cancel_calendar_event(uuid,uuid,bigint) from public;
grant execute on function brief.published_event_page_v3(uuid,timestamptz,timestamptz,uuid,int),
  brief.change_calendar_event(uuid,uuid,bigint,text,text,text,timestamptz,timestamptz,int),
  brief.cancel_calendar_event(uuid,uuid,bigint) to authenticated;
COMMIT;
