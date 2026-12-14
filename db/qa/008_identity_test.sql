-- Local synthetic identities only. Check loss of verification after admission.
BEGIN;
insert into auth.users (id,email,email_confirmed_at)
select ('73000000-0000-0000-0000-00000000000' || i)::uuid,
       'identity-' || i || '@example.invalid', now()
from generate_series(1,4) as i;
insert into brief.organizations (id,name) values
  ('13000000-0000-0000-0000-000000000001','QA identity');
insert into brief.directions (org_id,id,name) values
  ('13000000-0000-0000-0000-000000000001','43000000-0000-0000-0000-000000000001','QA');
insert into brief.platform_owner (user_id) values ('73000000-0000-0000-0000-000000000001');
insert into brief.members (org_id,user_id,role,state,display_name) values
  ('13000000-0000-0000-0000-000000000001','73000000-0000-0000-0000-000000000002','moderator','active','QA Moderator'),
  ('13000000-0000-0000-0000-000000000001','73000000-0000-0000-0000-000000000003','student','active','QA Student'),
  ('13000000-0000-0000-0000-000000000001','73000000-0000-0000-0000-000000000004','student','pending','QA Pending');

set local role authenticated;
do $$
declare
  org constant uuid := '13000000-0000-0000-0000-000000000001';
begin
  perform set_config('request.jwt.claim.sub','73000000-0000-0000-0000-000000000001',true);
  if brief.is_platform_owner() is distinct from true then raise exception 'verified owner'; end if;
  perform set_config('request.jwt.claim.sub','73000000-0000-0000-0000-000000000002',true);
  if brief.can_moderate(org) is distinct from true then raise exception 'verified moderator'; end if;
  perform set_config('request.jwt.claim.sub','73000000-0000-0000-0000-000000000003',true);
  if brief.is_internal(org) is distinct from true or (select count(*) from brief.members) <> 1 then
    raise exception 'verified student';
  end if;
  raise notice 'PASS verified owner, moderator and student retain scoped access';
end $$;

reset role;
update auth.users set email_confirmed_at = null where email like 'identity-%@example.invalid';
set local role authenticated;
do $$
declare
  org constant uuid := '13000000-0000-0000-0000-000000000001';
  student constant uuid := '73000000-0000-0000-0000-000000000003';
  pending constant uuid := '73000000-0000-0000-0000-000000000004';
  direction constant uuid := '43000000-0000-0000-0000-000000000001';
begin
  perform set_config('request.jwt.claim.sub', student::text, true);
  begin
    perform brief.issue_invite(org, 'student');
    raise exception 'unverified active student issued an invite';
  exception when insufficient_privilege then raise notice 'PASS invite denied after loss of verification';
  end;
  if brief.is_active(org) or brief.is_internal(org) or exists (select from brief.members)
     or exists (select from brief.organizations) then raise exception 'unverified membership visibility'; end if;
  raise notice 'PASS membership and organization hidden after loss of verification';

  perform set_config('request.jwt.claim.sub','73000000-0000-0000-0000-000000000002',true);
  begin
    perform brief.approve_member(org, pending);
    raise exception 'unverified moderator approved a member';
  exception when insufficient_privilege then raise notice 'PASS approval denied after loss of verification';
  end;

  perform set_config('request.jwt.claim.sub','73000000-0000-0000-0000-000000000001',true);
  if brief.is_platform_owner() or brief.can_moderate(org) then raise exception 'unverified owner'; end if;
  begin
    perform brief.appoint_moderator(org, student);
    raise exception 'unverified owner appointed moderator';
  exception when insufficient_privilege then raise notice 'PASS moderator appointment denied after loss of verification';
  end;
  begin
    perform brief.appoint_leader(org, direction, student);
    raise exception 'unverified owner appointed leader';
  exception when insufficient_privilege then raise notice 'PASS leader appointment denied after loss of verification';
  end;
  begin
    perform brief.restrict_member(org, student, 'suspended');
    raise exception 'unverified owner suspended a member';
  exception when insufficient_privilege then raise notice 'PASS restriction denied after loss of verification';
  end;
end $$;
reset role;
do $$
begin
  if exists (select from brief.invites) or exists (select from brief.audit_events) then
    raise exception 'denied operations left data';
  end if;
end $$;
ROLLBACK;
