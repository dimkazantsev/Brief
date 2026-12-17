-- Explicit recipient selection; public-internal announcements retain previous behavior.
BEGIN;
alter table brief.announcements add column targeted boolean not null default false,
  add column published_by uuid,
  add constraint targeted_announcement_author check(not targeted or published_by is not null);
create table brief.announcement_recipients(
  org_id uuid not null, announcement_id uuid not null, user_id uuid not null,
  primary key(org_id,announcement_id,user_id),
  foreign key(org_id,announcement_id) references brief.announcements(org_id,id),
  foreign key(org_id,user_id) references brief.members(org_id,user_id)
);
alter table brief.announcement_recipients enable row level security;
revoke all on brief.announcement_recipients from public,authenticated;
create index announcement_recipient_inbox on brief.announcement_recipients(org_id,user_id,announcement_id);

create function brief.publish_announcement_v2(o uuid,a uuid,n text,descr text,recipients uuid[] default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare eligible integer;
begin
  if not brief.verified_identity() or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if recipients is not null then
    if cardinality(recipients) not between 1 and 30
      or array_ndims(recipients)<>1 or array_position(recipients,null) is not null then
      raise exception 'invalid recipients';
    end if;
    perform 1 from brief.members m where m.org_id=o and m.user_id=any(recipients)
      and m.state='active' and m.role<>'external' order by m.user_id for share;
    get diagnostics eligible = row_count;
    if eligible<>cardinality(recipients) then raise exception 'invalid recipients'; end if;
  end if;
  perform brief.publish_announcement(o,a,n,descr);
  update brief.announcements set targeted=recipients is not null,published_by=auth.uid()
    where org_id=o and id=a;
  if recipients is not null then
    insert into brief.announcement_recipients(org_id,announcement_id,user_id)
      select o,a,u from unnest(recipients) u;
  end if;
  return a;
end$$;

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
      where a.org_id=o and a.id=after_id and a.published_internal and (not a.targeted or (a.published_by=actor and brief.can_moderate(o)) or exists(select 1 from brief.announcement_recipients ar where ar.org_id=o and ar.announcement_id=a.id and ar.user_id=actor));
    if not found then raise exception 'invalid cursor'; end if;
  end if;
  return query select a.id,a.title,a.body,a.created_at,r.read_at,member_ok and (not a.targeted or exists(select 1 from brief.announcement_recipients ar where ar.org_id=o and ar.announcement_id=a.id and ar.user_id=actor)),case when e.cancelled_at is null then e.starts_at else null end
    from brief.announcements a
    left join brief.announcement_reads r on r.org_id=a.org_id and r.announcement_id=a.id and r.user_id=actor
    left join brief.events e on e.org_id=a.org_id and e.announcement_id=a.id and e.published_internal
    where a.org_id=o and a.published_internal and (not a.targeted or (a.published_by=actor and brief.can_moderate(o)) or exists(select 1 from brief.announcement_recipients ar where ar.org_id=o and ar.announcement_id=a.id and ar.user_id=actor))
      and (after_id is null or (a.created_at,a.id)<(cursor_time,after_id))
    order by a.created_at desc,a.id desc limit least(20,greatest(1,coalesce(page_size,20)));
end$$;



create or replace function brief.acknowledge_announcement(o uuid,a uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); confirmed timestamptz;
begin
  if not brief.verified_identity() then raise exception 'forbidden' using errcode='42501'; end if;
  perform 1 from brief.members m where m.org_id=o and m.user_id=actor
    and m.state='active' and m.role<>'external' for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  perform 1 from brief.announcements n where n.org_id=o and n.id=a and n.published_internal and (not n.targeted or exists(select 1 from brief.announcement_recipients ar where ar.org_id=o and ar.announcement_id=n.id and ar.user_id=actor)) for share;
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

revoke all on function brief.publish_announcement_v2(uuid,uuid,text,text,uuid[]) from public;
grant execute on function brief.publish_announcement_v2(uuid,uuid,text,text,uuid[]) to authenticated;
COMMIT;
