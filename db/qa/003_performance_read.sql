-- Single-session plan inspection, not a concurrency or end-to-end benchmark.
\if :{?brief_in_transaction}
\else
BEGIN;
\endif
EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT id,title,state,due_at FROM brief.tasks WHERE org_id='10000000-0000-0000-0000-000000000003' AND project_id='50000000-0000-0000-0000-000000000001' AND state='assigned' ORDER BY due_at LIMIT 50;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','60000000-0000-0000-0000-000000000001',true);
EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT id,body,created_at FROM brief.messages WHERE org_id='10000000-0000-0000-0000-000000000003' AND channel_id='30000000-0000-0000-0000-000000000004' ORDER BY created_at DESC,id LIMIT 50;
\if :{?brief_in_transaction}
\else
ROLLBACK;
\endif
