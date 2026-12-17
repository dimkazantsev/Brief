-- Point reads recheck permissions and current state before opening a calendar card.
BEGIN;
create function brief.calendar_event_detail(o uuid,e uuid)
returns table(id uuid,kind text,title text,starts_at timestamptz,ends_at timestamptz,description text,location text,has_announcement boolean,capacity integer,signup_count bigint,registered boolean,can_signup boolean,version bigint,cancelled_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 return query select v.id,v.kind,v.title,v.starts_at,v.ends_at,v.description,v.location,v.announcement_id is not null,
   v.capacity,v.signup_count,s.user_id is not null,
   (v.cancelled_at is null and v.starts_at>statement_timestamp() and exists(
     select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid()
       and m.state='active' and m.role<>'external')),v.version,v.cancelled_at
 from brief.events v
 left join brief.event_signups s on s.org_id=v.org_id and s.event_id=v.id and s.user_id=auth.uid() and s.withdrawn_at is null
 where v.org_id=o and v.id=e and v.published_internal;
end$$;

create function brief.announcement_detail(o uuid,a_id uuid)
returns table(id uuid,title text,body text,created_at timestamptz,acknowledged_at timestamptz,can_acknowledge boolean,event_start timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); member_ok boolean;
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 select exists(select 1 from brief.members m where m.org_id=o and m.user_id=actor
   and m.state='active' and m.role<>'external') into member_ok;
 return query select a.id,a.title,a.body,a.created_at,r.read_at,
   member_ok and (not a.targeted or exists(select 1 from brief.announcement_recipients ar where ar.org_id=o and ar.announcement_id=a.id and ar.user_id=actor)),
   case when e.cancelled_at is null then e.starts_at else null end
 from brief.announcements a
 left join brief.announcement_reads r on r.org_id=a.org_id and r.announcement_id=a.id and r.user_id=actor
 left join brief.events e on e.org_id=a.org_id and e.announcement_id=a.id and e.published_internal
 where a.org_id=o and a.id=a_id and a.published_internal
   and (not a.targeted or (a.published_by=actor and brief.can_moderate(o)) or exists(
     select 1 from brief.announcement_recipients ar where ar.org_id=o and ar.announcement_id=a.id and ar.user_id=actor));
end$$;
revoke all on function brief.calendar_event_detail(uuid,uuid),brief.announcement_detail(uuid,uuid) from public;
grant execute on function brief.calendar_event_detail(uuid,uuid),brief.announcement_detail(uuid,uuid) to authenticated;
COMMIT;
