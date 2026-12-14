-- Reconstructed 36-assertion v05 workflow for a fresh disposable PostgreSQL QA database.
-- Requires migrations 001-004 and QA mock auth. Run via db/qa/check.sql.
-- Never apply to production. Fixtures roll back.
BEGIN;
insert into auth.users(id,email,email_confirmed_at) values
('72000000-0000-0000-0000-000000000001','qa-1@example.invalid',now()),
('72000000-0000-0000-0000-000000000002','qa-2@example.invalid',now()),
('72000000-0000-0000-0000-000000000003','qa-3@example.invalid',now()),
('72000000-0000-0000-0000-000000000004','qa-4@example.invalid',now()),
('72000000-0000-0000-0000-000000000005','qa-5@example.invalid',now()),
('72000000-0000-0000-0000-000000000008','qa-8@example.invalid',null),
('72000000-0000-0000-0000-000000000009','qa-9@example.invalid',now());
insert into brief.organizations(id,name) values('12000000-0000-0000-0000-000000000001','QA tasks'),('12000000-0000-0000-0000-000000000002','QA other');
insert into brief.platform_owner(user_id) values('72000000-0000-0000-0000-000000000001');
insert into brief.members(org_id,user_id,role,state,display_name) values
('12000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000002','moderator','active','QA 2'),
('12000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000003','student','active','QA 3'),
('12000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000004','student','graduated','QA 4'),
('12000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000005','external','active','QA 5'),
('12000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000009','student','pending','QA 9');
insert into brief.directions(org_id,id,name) values('12000000-0000-0000-0000-000000000001','42000000-0000-0000-0000-000000000001','QA direction');
set local role authenticated;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000001',true);
select brief.approve_member('12000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000009');
select brief.appoint_leader('12000000-0000-0000-0000-000000000001','42000000-0000-0000-0000-000000000001','72000000-0000-0000-0000-000000000003');
do $$begin if (brief.create_project('12000000-0000-0000-0000-000000000001','42000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','QA shared project')='52000000-0000-0000-0000-000000000001'::uuid) is distinct from true then raise exception 'FAIL owner creates project';end if;raise notice 'PASS owner creates project';end$$;
do $$begin if (brief.create_task('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050','QA task 50','Synthetic test',now()+interval '1 day',array['72000000-0000-0000-0000-000000000003'::uuid,'72000000-0000-0000-0000-000000000009'::uuid])='82000000-0000-0000-0000-000000000050'::uuid) is distinct from true then raise exception 'FAIL owner creates task without org membership';end if;raise notice 'PASS owner creates task without org membership';end$$;
do $$begin if ((select count(*)=1 from brief.project_page('12000000-0000-0000-0000-000000000001') where id='52000000-0000-0000-0000-000000000001' and can_manage)) is distinct from true then raise exception 'FAIL owner project list';end if;raise notice 'PASS owner project list';end$$;
do $$begin if ((select jsonb_array_length(performers)=2 from brief.task_page('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001') where id='82000000-0000-0000-0000-000000000050')) is distinct from true then raise exception 'FAIL two performers';end if;raise notice 'PASS two performers';end$$;
do $$begin begin perform brief.create_task('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051','QA task 51','Synthetic test',now()+interval '1 day',array['72000000-0000-0000-0000-000000000003'::uuid,'72000000-0000-0000-0000-000000000003'::uuid]);raise exception 'FAIL duplicate assignee rejected' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS duplicate assignee rejected';end$$;
do $$begin begin perform brief.create_task('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051','QA task 51','Synthetic test',now()+interval '1 day',array['72000000-0000-0000-0000-000000000003'::uuid,'72000000-0000-0000-0000-000000000004'::uuid]);raise exception 'FAIL graduate assignment rejected' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS graduate assignment rejected';end$$;
do $$begin begin perform brief.create_task('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051','QA task 51','Synthetic test',now()+interval '1 day',array['72000000-0000-0000-0000-000000000003'::uuid,'72000000-0000-0000-0000-000000000005'::uuid]);raise exception 'FAIL external assignment rejected' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS external assignment rejected';end$$;
do $$begin if (not has_table_privilege(current_user,'brief.tasks','INSERT') and not has_table_privilege(current_user,'brief.task_assignees','UPDATE')) is distinct from true then raise exception 'FAIL direct writes blocked';end if;raise notice 'PASS direct writes blocked';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000009',true);
do $$begin begin perform brief.create_project('12000000-0000-0000-0000-000000000001','42000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000002','Bad project');raise exception 'FAIL student project denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS student project denied';end$$;
do $$begin begin perform brief.create_task('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051','QA task 51','Synthetic test',now()+interval '1 day',array['72000000-0000-0000-0000-000000000003'::uuid]);raise exception 'FAIL student task create denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS student task create denied';end$$;
do $$begin if ((select count(*)=1 from brief.task_page('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001',null,40,true))) is distinct from true then raise exception 'FAIL mine list';end if;raise notice 'PASS mine list';end$$;
do $$begin begin perform brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',1,'submit',null);raise exception 'FAIL skip accept denied' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS skip accept denied';end$$;
do $$begin begin perform brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',1,'decline',null);raise exception 'FAIL empty reason denied' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS empty reason denied';end$$;
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',1,'accept',null)->>'state'='in_progress') is distinct from true then raise exception 'FAIL accept';end if;raise notice 'PASS accept';end$$;
do $$begin begin perform brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',1,'submit',null);raise exception 'FAIL stale version denied' using errcode='XX000';exception when serialization_failure then null;end;raise notice 'PASS stale version denied';end$$;
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',2,'submit',null)->>'state'='in_progress') is distinct from true then raise exception 'FAIL partial completion not review';end if;raise notice 'PASS partial completion not review';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000003',true);
do $$begin if (brief.can_manage_direction('12000000-0000-0000-0000-000000000001','42000000-0000-0000-0000-000000000001')) is distinct from true then raise exception 'FAIL leader permissions';end if;raise notice 'PASS leader permissions';end$$;
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',3,'accept',null)->>'state'='in_progress') is distinct from true then raise exception 'FAIL second accepts';end if;raise notice 'PASS second accepts';end$$;
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',4,'submit',null)->>'state'='review') is distinct from true then raise exception 'FAIL all submit review';end if;raise notice 'PASS all submit review';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000009',true);
do $$begin begin perform brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',5,'approve',null);raise exception 'FAIL student approval denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS student approval denied';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000002',true);
do $$begin begin perform brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',5,'return',null);raise exception 'FAIL return no reason denied' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS return no reason denied';end$$;
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',5,'return','Needs revision')->>'state'='in_progress') is distinct from true then raise exception 'FAIL moderator returns';end if;raise notice 'PASS moderator returns';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000003',true);
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',6,'submit',null)->>'state'='in_progress') is distinct from true then raise exception 'FAIL resubmit partial';end if;raise notice 'PASS resubmit partial';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000009',true);
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',7,'submit',null)->>'state'='review') is distinct from true then raise exception 'FAIL resubmit all';end if;raise notice 'PASS resubmit all';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000001',true);
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',8,'approve',null)->>'state'='done') is distinct from true then raise exception 'FAIL owner approves';end if;raise notice 'PASS owner approves';end$$;
do $$begin begin perform brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000050',9,'approve',null);raise exception 'FAIL closed task mutation denied' using errcode='XX000';exception when raise_exception then null;end;raise notice 'PASS closed task mutation denied';end$$;
do $$begin if ((select bool_and(a.assignment_state='done') from brief.task_assignees a where a.org_id='12000000-0000-0000-0000-000000000001' and a.task_id='82000000-0000-0000-0000-000000000050')) is distinct from true then raise exception 'FAIL performers completed';end if;raise notice 'PASS performers completed';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000003',true);
do $$begin if (brief.create_task('12000000-0000-0000-0000-000000000001','52000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051','QA task 51','Synthetic test',now()+interval '1 day',array['72000000-0000-0000-0000-000000000003'::uuid,'72000000-0000-0000-0000-000000000009'::uuid])='82000000-0000-0000-0000-000000000051'::uuid) is distinct from true then raise exception 'FAIL leader cross-member assignment';end if;raise notice 'PASS leader cross-member assignment';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000009',true);
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051',1,'decline','Other commitment')->>'state'='in_progress') is distinct from true then raise exception 'FAIL decline one not whole';end if;raise notice 'PASS decline one not whole';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000003',true);
do $$begin if (brief.task_action('12000000-0000-0000-0000-000000000001','82000000-0000-0000-0000-000000000051',2,'decline','Unavailable')->>'state'='declined') is distinct from true then raise exception 'FAIL all decline';end if;raise notice 'PASS all decline';end$$;
do $$begin if ((select count(*)=2 from brief.task_assignees where org_id='12000000-0000-0000-0000-000000000001' and task_id='82000000-0000-0000-0000-000000000051' and declined_reason is not null)) is distinct from true then raise exception 'FAIL decline reasons stored';end if;raise notice 'PASS decline reasons stored';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000005',true);
do $$begin begin perform brief.project_page('12000000-0000-0000-0000-000000000001');raise exception 'FAIL external project listing denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS external project listing denied';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000004',true);
do $$begin begin perform brief.task_page('12000000-0000-0000-0000-000000000001');raise exception 'FAIL graduate task listing denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS graduate task listing denied';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000009',true);
do $$begin begin perform brief.task_page('12000000-0000-0000-0000-000000000002');raise exception 'FAIL cross-org task listing denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS cross-org task listing denied';end$$;
select set_config('request.jwt.claim.sub','72000000-0000-0000-0000-000000000008',true);
do $$begin begin perform brief.task_page('12000000-0000-0000-0000-000000000001');raise exception 'FAIL unverified identity denied' using errcode='XX000';exception when insufficient_privilege then null;end;raise notice 'PASS unverified identity denied';end$$;
reset role;
do $$begin if ((select count(*)=12 from brief.audit_events where org_id='12000000-0000-0000-0000-000000000001' and object_id in ('82000000-0000-0000-0000-000000000050','82000000-0000-0000-0000-000000000051') and action like 'task.%')) is distinct from true then raise exception 'FAIL audit events count';end if;raise notice 'PASS audit events count';end$$;
ROLLBACK;
