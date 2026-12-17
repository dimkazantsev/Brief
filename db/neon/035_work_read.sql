-- Private Neon server boundary for RUST 04A list operations.
-- The caller must first validate the opaque session with Managed Better Auth.
-- No role grants or public Data API activation are part of this migration.
begin;
do $guard$
begin
  if current_database() not in ('brief_rust04a_qa','brief_qa')
     or to_regclass('neon_auth."session"') is null
     or to_regprocedure('brief.neon_project_identity(uuid)') is null then
    raise exception 'Neon identity projection and session schema required';
  end if;
end $guard$;

create function brief.neon_work_read(
  u uuid, s uuid, o uuid, route text,
  window_start timestamptz, window_end timestamptz,
  after_id uuid, page_size integer
) returns jsonb language plpgsql security definer
set search_path='' as $fn$
declare
  result jsonb;
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
begin
  if route is null or route not in ('calendar','timetable','events','announcements')
     or page_size is null or page_size not between 1 and 20 then
    raise exception 'invalid read request' using errcode='22023';
  end if;
  if route='announcements' then
    if window_start is not null or window_end is not null then
      raise exception 'unexpected window' using errcode='22023';
    end if;
  elsif window_start is null or window_end is null
     or not isfinite(window_start) or not isfinite(window_end)
     or window_end<=window_start or window_end-window_start>interval '8 days' then
    raise exception 'invalid window' using errcode='22023';
  end if;
  -- Independently check provider-side session identity and expiry.
  -- Never accept a browser-supplied subject or a caller's existing GUC.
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
  -- Fixed dispatch; preserve the existing audience, cursor and group checks.
  case route
    when 'calendar' then
      select jsonb_agg(to_jsonb(r) order by r.id) into result
      from brief.calendar_task_page(o,window_start,window_end,after_id,page_size) r;
    when 'timetable' then
      select jsonb_agg(to_jsonb(r) order by r.id) into result
      from brief.group_timetable_page(o,window_start,window_end,after_id,page_size) r;
    when 'events' then
      select jsonb_agg(to_jsonb(r) order by r.id) into result
      from brief.published_event_page_v3(o,window_start,window_end,after_id,page_size) r;
    when 'announcements' then
      select jsonb_agg(to_jsonb(r) order by r.created_at desc,r.id desc) into result
      from brief.announcement_page(o,after_id,page_size) r;
  end case;
  -- Neon rejects the function-level SET clause for this parameter.
  -- Restore it explicitly on success. A failing statement rolls back its changes.
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  return coalesce(result,'[]'::jsonb);
end $fn$;
revoke all on function brief.neon_work_read(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer) from public,authenticated;
commit;
