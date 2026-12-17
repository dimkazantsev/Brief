-- Validate the participant's displayed version under the mutation lock.
BEGIN;
create function brief.event_signup_versioned(o uuid,e uuid,expected bigint,withdraw boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); current_version bigint;
begin
 if not brief.verified_identity() then raise exception 'forbidden' using errcode='42501'; end if;
 perform 1 from brief.members m where m.org_id=o and m.user_id=actor
   and m.state='active' and m.role<>'external' for share;
 if not found then raise exception 'forbidden' using errcode='42501'; end if;
 select v.version into current_version from brief.events v
   where v.org_id=o and v.id=e and v.published_internal for update;
 if not found then raise exception 'forbidden' using errcode='42501'; end if;
 if expected is null or expected<>current_version or withdraw is null then
   raise exception 'stale event' using errcode='40001';
 end if;
 if withdraw then return brief.withdraw_calendar_signup(o,e); end if;
 return brief.signup_calendar_event(o,e);
end$$;
revoke all on function brief.event_signup_versioned(uuid,uuid,bigint,boolean) from public;
grant execute on function brief.event_signup_versioned(uuid,uuid,bigint,boolean) to authenticated;
COMMIT;
