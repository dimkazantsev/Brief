-- Synthetic benchmark, after 005 on isolated QA only. Never run on production.
\if :{?brief_in_transaction}
\else
BEGIN;
\endif
INSERT INTO auth.users(id,email,email_confirmed_at) SELECT ('60000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid, 'perf-'||i||'@example.invalid', now() FROM generate_series(1,100) i;
INSERT INTO brief.organizations(id,name) VALUES ('10000000-0000-0000-0000-000000000003','QA performance synthetic');
INSERT INTO brief.members(org_id,user_id,state,display_name) SELECT '10000000-0000-0000-0000-000000000003',('60000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid,'active','QA simulated '||i FROM generate_series(1,100) i;
INSERT INTO brief.directions(org_id,id,name) VALUES ('10000000-0000-0000-0000-000000000003','40000000-0000-0000-0000-000000000001','QA direction');
INSERT INTO brief.projects(org_id,id,direction_id,title) VALUES ('10000000-0000-0000-0000-000000000003','50000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','QA project');
INSERT INTO brief.tasks(org_id,project_id,creator_id,created_by,title,due_at) SELECT '10000000-0000-0000-0000-000000000003','50000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000001','QA task '||i,now()+i*interval '1 minute' FROM generate_series(1,10000) i;
INSERT INTO brief.channels(org_id,id,kind,name) VALUES ('10000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000004','group','QA performance channel');
INSERT INTO brief.channel_members SELECT '10000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000004',user_id FROM brief.members WHERE org_id='10000000-0000-0000-0000-000000000003';
INSERT INTO brief.messages(org_id,channel_id,author_id,kind,body,created_at) SELECT '10000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000004','60000000-0000-0000-0000-000000000001','text','QA message '||i,now()-i*interval '1 second' FROM generate_series(1,20000) i;
ANALYZE brief.tasks;
ANALYZE brief.messages;
ANALYZE brief.members;
ANALYZE brief.channel_members;
\if :{?brief_in_transaction}
\else
COMMIT;
\endif
