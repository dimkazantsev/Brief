-- Publish organization-wide internal events. Existing unclassified events remain hidden.
BEGIN;
alter table brief.events
  add column published_internal boolean not null default false,
  add column description text not null default '' check(length(description)<=1000),
  add column location text not null default '' check(length(location)<=150),
  add column announcement_id uuid,
  add foreign key(org_id,announcement_id) references brief.announcements(org_id,id),
  add constraint published_event_shape check(not published_internal or
    (kind in ('event','consultation') and ends_at is not null
     and isfinite(starts_at) and isfinite(ends_at)
     and ends_at-starts_at<=interval '24 hours'
     and length(btrim(title)) between 2 and 150
     and ((kind='consultation')=(announcement_id is not null))));
create index published_event_week on brief.events(org_id,starts_at,id) where published_internal;

create function brief.publish_calendar_event(o uuid,e uuid,k text,n text,descr text,place text,starts timestamptz,ends timestamptz)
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
    insert into brief.announcements(org_id,id,title,body)
      values(o,e,'Консультация: '||btrim(n),btrim(descr)||chr(10)||btrim(place));
  end if;
  insert into brief.events(org_id,id,kind,title,starts_at,ends_at,published_internal,description,location,announcement_id)
    values(o,e,k,btrim(n),starts,ends,true,btrim(descr),btrim(place),case when k='consultation' then e else null end);
  insert into brief.audit_events(org_id,actor_id,action,object_id)
    values(o,auth.uid(),'event.publish',e);
  return e;
end$$;

create function brief.published_event_page(o uuid,window_start timestamptz,window_end timestamptz,after_id uuid default null,page_size int default 20)
returns table(id uuid,kind text,title text,starts_at timestamptz,ends_at timestamptz,description text,location text,has_announcement boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if not brief.verified_identity() or not brief.is_internal(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if window_start is null or window_end is null or not isfinite(window_start) or not isfinite(window_end)
     or window_end<=window_start or window_end-window_start>interval '8 days' then
    raise exception 'invalid calendar range';
  end if;
  return query select ev.id,ev.kind,ev.title,ev.starts_at,ev.ends_at,ev.description,ev.location,ev.announcement_id is not null
    from brief.events ev where ev.org_id=o and ev.published_internal
    and ev.starts_at>=window_start and ev.starts_at<window_end
    and (after_id is null or ev.id>after_id)
    order by ev.id limit least(20,greatest(1,coalesce(page_size,20)));
end$$;
revoke all on function brief.publish_calendar_event(uuid,uuid,text,text,text,text,timestamptz,timestamptz),brief.published_event_page(uuid,timestamptz,timestamptz,uuid,int) from public;
grant execute on function brief.publish_calendar_event(uuid,uuid,text,text,text,text,timestamptz,timestamptz),brief.published_event_page(uuid,timestamptz,timestamptz,uuid,int) to authenticated;
COMMIT;
