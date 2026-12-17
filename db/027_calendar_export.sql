-- Explicit personal export only; no third-party account or scheduled delivery.
BEGIN;
create function brief.calendar_export_event(o uuid,e uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare ev record; lead integer;
begin
 if not brief.verified_identity() or not brief.is_internal(o)
   or not exists(select 1 from brief.organizations v where v.id=o) then
   raise exception 'forbidden' using errcode='42501';
 end if;
 select * into ev from brief.calendar_event_detail(o,e) d
 where d.registered and d.cancelled_at is null and d.can_signup;
 if not found then raise exception 'forbidden' using errcode='42501'; end if;
 select coalesce((select p.minutes from brief.event_reminder_preferences p where p.user_id=auth.uid()),60) into lead;
 return jsonb_build_object('id',ev.id,'org',o,'version',ev.version,'title',ev.title,'location',ev.location,
   'start',to_char(ev.starts_at at time zone 'UTC','YYYYMMDD"T"HH24MISS"Z"'),
   'end',to_char(ev.ends_at at time zone 'UTC','YYYYMMDD"T"HH24MISS"Z"'),
   'stamp',to_char(statement_timestamp() at time zone 'UTC','YYYYMMDD"T"HH24MISS"Z"'),
   'minutes',lead);
end$$;
revoke all on function brief.calendar_export_event(uuid,uuid) from public;
grant execute on function brief.calendar_export_event(uuid,uuid) to authenticated;
COMMIT;
