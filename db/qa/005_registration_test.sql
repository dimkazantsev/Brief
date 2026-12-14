-- Dedicated synthetic fixtures. Run only on an isolated QA DB after migrations 001-003.
BEGIN;
insert into auth.users(id,email,email_confirmed_at) values
('71000000-0000-0000-0000-000000000001','owner@example.invalid',now()),
('71000000-0000-0000-0000-000000000002','moderator@example.invalid',now()),
('71000000-0000-0000-0000-000000000003','student@example.invalid',now()),
('71000000-0000-0000-0000-000000000004','pending@example.invalid',now()),
('71000000-0000-0000-0000-000000000005','external@example.invalid',now()),
('71000000-0000-0000-0000-000000000006','new@example.invalid',now()),
('71000000-0000-0000-0000-000000000007','unverified@example.invalid',null);
insert into brief.organizations(id,name) values('11000000-0000-0000-0000-000000000004','QA v04'),('11000000-0000-0000-0000-000000000005','QA other');
-- Previous suite rolls back its owner fixture. Refuse to overwrite any existing owner.
insert into brief.platform_owner(user_id) values('71000000-0000-0000-0000-000000000001');
insert into brief.members(org_id,user_id,role,state,display_name) values
('11000000-0000-0000-0000-000000000004','71000000-0000-0000-0000-000000000002','moderator','active','QA Moderator'),
('11000000-0000-0000-0000-000000000004','71000000-0000-0000-0000-000000000003','student','active','QA Student'),
('11000000-0000-0000-0000-000000000004','71000000-0000-0000-0000-000000000004','student','pending','QA Applicant'),
('11000000-0000-0000-0000-000000000004','71000000-0000-0000-0000-000000000005','external','active','QA External');
insert into brief.directions(org_id,name) values('11000000-0000-0000-0000-000000000004','QA Direction');
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000001',true);
do $$begin if brief.access_context('11000000-0000-0000-0000-000000000004')->>'role' is distinct from 'owner' then raise exception 'owner context';end if;end$$;
do $$begin if (select count(*) from brief.member_directory('11000000-0000-0000-0000-000000000004','pending'))<>1 then raise exception 'pending count';end if;end$$;
do $$begin if (select count(*) from brief.member_directory('11000000-0000-0000-0000-000000000004',null,null,1))<>1 then raise exception 'pagination';end if;end$$;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000002',true);
do $$begin begin perform brief.member_directory('11000000-0000-0000-0000-000000000005');raise exception 'other org' using errcode='XX000';exception when insufficient_privilege then null;end;end$$;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000003',true);
do $$begin begin perform brief.member_directory('11000000-0000-0000-0000-000000000004');raise exception 'student directory' using errcode='XX000';exception when insufficient_privilege then null;end;end$$;
do $$
declare token text;
begin
  token := brief.issue_invite('11000000-0000-0000-0000-000000000004','student');
  if (token ~ '^[0-9a-f]{64}$') is distinct from true then
    raise exception 'invalid invite format';
  end if;
  perform set_config('brief.test_invite_token', token, true);
end $$;
select set_config('brief.test_invite_id',(select id::text from brief.invite_directory('11000000-0000-0000-0000-000000000004') where status='active' limit 1),true);
do $$begin if brief.revoke_invite('11000000-0000-0000-0000-000000000004',current_setting('brief.test_invite_id')::uuid) is distinct from true then raise exception 'revoke failed';end if;if brief.revoke_invite('11000000-0000-0000-0000-000000000004',current_setting('brief.test_invite_id')::uuid) is distinct from false then raise exception 'repeat revoke';end if;end$$;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000004',true);
do $$begin if brief.access_context('11000000-0000-0000-0000-000000000004')->>'state' is distinct from 'pending' then raise exception 'pending state';end if;if jsonb_array_length(brief.access_context('11000000-0000-0000-0000-000000000004')->'directions') is distinct from 0 then raise exception 'pending data';end if;end$$;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000005',true);
do $$begin if jsonb_array_length(brief.access_context('11000000-0000-0000-0000-000000000004')->'directions') is distinct from 0 then raise exception 'external directions';end if;end$$;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000006',true);
do $$begin begin perform brief.register_member('11000000-0000-0000-0000-000000000004','QA Revoked',2::smallint,'QA','00000','new@example.invalid',current_setting('brief.test_invite_token'));raise exception 'revoked token accepted' using errcode='XX000';exception when raise_exception then if sqlerrm <> 'invalid invitation' then raise; end if;end;end$$;
select set_config('request.jwt.claim.sub','71000000-0000-0000-0000-000000000007',true);
do $$begin begin perform brief.access_context('11000000-0000-0000-0000-000000000004');raise exception 'unverified identity allowed' using errcode='XX000';exception when insufficient_privilege then null;end;end$$;
do $$begin raise notice 'PASS registration, permissions and invitation revocation';end$$;
reset role;
ROLLBACK;
