-- RUST 04A Neon browser context and minimal announcement recipient directory.
-- Private server boundary; runtime grants require separate acceptance.
begin;
do $guard$
begin
  if current_database() not in ('brief_rust04a_qa','brief_qa')
     or to_regprocedure('brief.neon_work_write(uuid,uuid,uuid,text,jsonb)') is null then
    raise exception 'Neon write boundary required';
  end if;
end $guard$;
create or replace function brief.neon_work_extra(u uuid,s uuid,o uuid,route text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  result jsonb;
  page_size integer;
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
begin
  if route is null or route not in ('event-detail','announcement-detail','export-event',
    'event-participants','event-templates','save-event-template','archive-event-template',
    'event-reminders','set-reminder-preference','acknowledge-reminder','get-timezone','set-timezone','calendar-context','announcement-recipients')
     or payload is null or jsonb_typeof(payload)<>'object'
     or octet_length(payload::text)>16384 then
    raise exception 'invalid calendar request' using errcode='22023';
  end if;
  if route in ('event-participants','event-templates','event-reminders') then
    page_size:=(payload->>'page_size')::integer;
    if page_size is null or page_size not between 1 and 20 then
      raise exception 'invalid page size' using errcode='22023';
    end if;
  end if;
  if u is null or s is null or o is null or not exists (
    select 1 from neon_auth."session" ns
    join neon_auth."user" m on m.id=ns."userId"
    where ns.id=s and ns."userId"=u and ns."expiresAt">statement_timestamp()
      and m."emailVerified" is true
  ) then
    raise exception 'session required' using errcode='42501';
  end if;
  if not brief.neon_project_identity(u) then
    raise exception 'identity required' using errcode='42501';
  end if;
  perform set_config('request.jwt.claim.sub',u::text,true);
  if not exists(select 1 from brief.organizations v where v.id=o)
     or not brief.is_internal(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  case route
    when 'calendar-context' then
      result:=brief.access_context(o);
    when 'announcement-recipients' then
      page_size:=(payload->>'page_size')::integer;
      if page_size is null or page_size not between 1 and 40 then
        raise exception 'invalid recipient page size' using errcode='22023';
      end if;
      if not brief.can_moderate(o) then
        raise exception 'forbidden' using errcode='42501';
      end if;
      select coalesce(jsonb_agg(to_jsonb(r) order by r.user_id),'[]'::jsonb) into result
      from (
        select m.user_id,m.display_name,m.role
        from brief.members m where m.org_id=o and m.state='active' and m.role<>'external'
          and ((payload->>'after_id') is null or m.user_id>(payload->>'after_id')::uuid)
        order by m.user_id limit page_size
      ) r;
    when 'event-detail' then
      select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into result
      from brief.calendar_event_detail(o,(payload->>'e')::uuid) r;
    when 'announcement-detail' then
      select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into result
      from brief.announcement_detail(o,(payload->>'a_id')::uuid) r;
    when 'export-event' then
      result:=brief.calendar_export_event(o,(payload->>'e')::uuid);
    when 'event-participants' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.user_id),'[]'::jsonb) into result
      from brief.event_participant_page(o,(payload->>'e')::uuid,(payload->>'after_id')::uuid,page_size) r;
    when 'event-templates' then
      select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) into result
      from brief.event_template_page(o,(payload->>'after_id')::uuid,page_size) r;
    when 'save-event-template' then
      result:=to_jsonb(brief.save_event_template(o,(payload->>'t')::uuid,payload->>'k',
        payload->>'n',payload->>'descr',payload->>'place',(payload->>'places')::integer,(payload->>'minutes')::integer));
    when 'archive-event-template' then
      result:=to_jsonb(brief.archive_event_template(o,(payload->>'t')::uuid));
    when 'event-reminders' then
      result:=brief.event_reminder_page(o,(payload->>'after_id')::uuid,page_size);
    when 'set-reminder-preference' then
      result:=brief.set_event_reminder_preference(o,(payload->>'minutes')::integer);
    when 'acknowledge-reminder' then
      result:=brief.acknowledge_event_reminder(o,(payload->>'e')::uuid,(payload->>'expected')::bigint);
    when 'get-timezone' then
      result:=brief.get_user_timezone(o);
    when 'set-timezone' then
      if not payload?'z' then raise exception 'missing timezone' using errcode='22023'; end if;
      result:=brief.set_user_timezone(o,payload->>'z');
  end case;
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  return result;
end $fn$;
revoke all on function brief.neon_work_extra(uuid,uuid,uuid,text,jsonb) from public,authenticated;
commit;
