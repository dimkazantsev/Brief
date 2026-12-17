-- Explicitly published internal announcements; legacy unclassified rows stay hidden.
BEGIN;
alter table brief.announcements add column published_internal boolean not null default false;
update brief.announcements a set published_internal=true
  where exists(select 1 from brief.events e where e.org_id=a.org_id
    and e.announcement_id=a.id and e.published_internal and e.kind='consultation');
alter table brief.announcements add constraint published_announcement_shape
  check(not published_internal or (length(btrim(title)) between 2 and 180
    and length(body)<=2000 and isfinite(created_at)));
create index announcement_feed on brief.announcements(org_id,created_at desc,id desc) where published_internal;

create or replace function brief.publish_calendar_event(o uuid,e uuid,k text,n text,descr text,place text,starts timestamptz,ends timestamptz)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if e is null or k is null or k not in ('event','consultation')
    or n is null or length(btrim(n)) not between 2 and 150
    or descr is null or length(descr)>1000 or place is null or length(place)>150
    or starts is null or ends is null or not isfinite(starts) or not isfinite(ends)
    or ends<=starts or ends-starts>interval '24 hours' then
    raise exception 'invalid event';
  end if;
  if k='consultation' then
    insert into brief.announcements(org_id,id,title,body,published_internal)
      values(o,e,'Консультация: '||btrim(n),btrim(descr)||chr(10)||btrim(place),true);
  end if;
  insert into brief.events(org_id,id,kind,title,starts_at,ends_at,published_internal,description,location,announcement_id)
    values(o,e,k,btrim(n),starts,ends,true,btrim(descr),btrim(place),case when k='consultation' then e else null end);
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,auth.uid(),'event.publish',e);
  return e;
end$$;


create function brief.publish_announcement(o uuid,a uuid,n text,descr text)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if a is null or n is null or length(btrim(n)) not between 2 and 180
    or descr is null or length(btrim(descr)) not between 1 and 2000 then
    raise exception 'invalid announcement';
  end if;
  insert into brief.announcements(org_id,id,title,body,published_internal)
    values(o,a,btrim(n),btrim(descr),true);
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,auth.uid(),'announcement.publish',a);
  return a;
end$$;

create function brief.announcement_page(o uuid,after_id uuid default null,page_size int default 20)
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
  return query select a.id,a.title,a.body,a.created_at,r.read_at,member_ok,e.starts_at
    from brief.announcements a
    left join brief.announcement_reads r on r.org_id=a.org_id and r.announcement_id=a.id and r.user_id=actor
    left join brief.events e on e.org_id=a.org_id and e.id=a.id and e.announcement_id=a.id and e.published_internal
    where a.org_id=o and a.published_internal
      and (after_id is null or (a.created_at,a.id)<(cursor_time,after_id))
    order by a.created_at desc,a.id desc limit least(20,greatest(1,coalesce(page_size,20)));
end$$;

create function brief.acknowledge_announcement(o uuid,a uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); confirmed timestamptz;
begin
  if not brief.verified_identity() then raise exception 'forbidden' using errcode='42501'; end if;
  perform 1 from brief.members m where m.org_id=o and m.user_id=actor
    and m.state='active' and m.role<>'external' for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  perform 1 from brief.announcements n where n.org_id=o and n.id=a and n.published_internal for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  insert into brief.announcement_reads(org_id,announcement_id,user_id) values(o,a,actor)
    on conflict(org_id,announcement_id,user_id) do nothing returning read_at into confirmed;
  if found then
    insert into brief.audit_events(org_id,actor_id,action,object_id)
      values(o,actor,'announcement.acknowledge',a);
  else
    select r.read_at into confirmed from brief.announcement_reads r
      where r.org_id=o and r.announcement_id=a and r.user_id=actor;
  end if;
  return jsonb_build_object('acknowledged_at',confirmed);
end$$;
revoke all on function brief.publish_announcement(uuid,uuid,text,text),brief.announcement_page(uuid,uuid,int),
  brief.acknowledge_announcement(uuid,uuid) from public;
grant execute on function brief.publish_announcement(uuid,uuid,text,text),brief.announcement_page(uuid,uuid,int),
  brief.acknowledge_announcement(uuid,uuid) to authenticated;
COMMIT;
