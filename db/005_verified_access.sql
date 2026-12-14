-- After 004. Apply forward only in an approved environment.
-- Recheck the provider's confirmation at the shared permission boundary, even
-- for an active membership or a previously bootstrapped platform owner.
begin;

create or replace function brief.is_platform_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select brief.verified_identity() and exists (
    select from brief.platform_owner where user_id = auth.uid()
  )
$$;

create or replace function brief.is_active(o uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select brief.is_platform_owner() or (brief.verified_identity() and exists (
    select from brief.members m
    where m.org_id = o and m.user_id = auth.uid() and m.state = 'active'
  ))
$$;

create or replace function brief.is_internal(o uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select brief.is_platform_owner() or (brief.verified_identity() and exists (
    select from brief.members m
    where m.org_id = o and m.user_id = auth.uid() and m.state = 'active' and m.role <> 'external'
  ))
$$;

create or replace function brief.can_moderate(o uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select brief.is_platform_owner() or (brief.verified_identity() and exists (
    select from brief.members m
    where m.org_id = o and m.user_id = auth.uid() and m.state = 'active' and m.role = 'moderator'
  ))
$$;

-- The existing self-read branch previously checked only the subject identifier.
alter policy own_membership on brief.members using (
  (user_id = (select auth.uid()) and (select brief.verified_identity()))
  or brief.can_moderate(org_id)
);

revoke all on function brief.is_platform_owner(), brief.is_active(uuid),
  brief.is_internal(uuid), brief.can_moderate(uuid) from public;
grant execute on function brief.is_platform_owner(), brief.is_active(uuid),
  brief.is_internal(uuid), brief.can_moderate(uuid) to authenticated;

commit;
