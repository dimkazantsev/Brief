-- Initial schema applied to isolated PostgreSQL 17 QA with a mock auth adapter.
-- No data from existing projects. Writes denied to clients by default.
begin;
create schema if not exists brief;
revoke all on schema brief from public;
grant usage on schema brief to authenticated;
create type brief.member_role as enum ('owner','moderator','leader','student','external');
create type brief.member_state as enum ('pending','active','suspended','graduated');
create type brief.task_state as enum ('assigned','in_progress','review','done','declined','cancelled');
create table brief.organizations(id uuid primary key default gen_random_uuid(),name text not null, created_at timestamptz not null default now());
create table brief.members(org_id uuid not null references brief.organizations, user_id uuid not null references auth.users, role brief.member_role not null default 'student', state brief.member_state not null default 'pending', display_name text not null, primary key(org_id,user_id));
create table brief.member_details(org_id uuid not null,user_id uuid not null, course smallint check(course between 1 and 10), group_name text, phone text, email text, photo_key text, primary key(org_id,user_id),foreign key(org_id,user_id) references brief.members on delete cascade);
create table brief.directions(org_id uuid not null references brief.organizations, id uuid not null default gen_random_uuid(),name text not null,primary key(org_id,id),unique(org_id,name));
create table brief.direction_members(org_id uuid not null,direction_id uuid not null,user_id uuid not null,lead boolean not null default false,primary key(org_id,direction_id,user_id),foreign key(org_id,direction_id) references brief.directions,foreign key(org_id,user_id) references brief.members);
create table brief.projects(org_id uuid not null, id uuid not null default gen_random_uuid(),direction_id uuid not null,title text not null,primary key(org_id,id),foreign key(org_id,direction_id) references brief.directions);
create table brief.tasks(org_id uuid not null, id uuid not null default gen_random_uuid(), project_id uuid not null, creator_id uuid not null,title text not null,description text not null default '',state brief.task_state not null default 'assigned', due_at timestamptz,version bigint not null default 1,created_at timestamptz not null default now(),primary key(org_id,id),foreign key(org_id,project_id) references brief.projects,foreign key(org_id,creator_id) references brief.members);
create table brief.task_assignees(org_id uuid not null,task_id uuid not null,user_id uuid not null, declined_reason text,primary key(org_id,task_id,user_id),foreign key(org_id,task_id) references brief.tasks on delete cascade,foreign key(org_id,user_id) references brief.members);
create index task_assignee_lookup on brief.task_assignees(org_id,user_id,task_id);
create index task_project_state on brief.tasks(org_id,project_id,state,due_at);
create table brief.channels(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),kind text not null check(kind in ('direct','group','direction')),name text not null,primary key(org_id,id));
create table brief.channel_members(org_id uuid not null,channel_id uuid not null,user_id uuid not null,primary key(org_id,channel_id,user_id),foreign key(org_id,channel_id) references brief.channels,foreign key(org_id,user_id) references brief.members);
create table brief.messages(org_id uuid not null,channel_id uuid not null,id uuid not null default gen_random_uuid(),author_id uuid not null,reply_to uuid,kind text not null check(kind in ('text','voice')),body text,voice_key text,created_at timestamptz not null default now(),expires_at timestamptz,primary key(org_id,channel_id,id),foreign key(org_id,channel_id) references brief.channels,foreign key(org_id,author_id) references brief.members,foreign key(org_id,channel_id,reply_to) references brief.messages(org_id,channel_id,id),check((kind='voice' and voice_key is not null and body is null and expires_at is not null and expires_at<=created_at+interval '1 hour') or (kind='text' and body is not null and voice_key is null and expires_at is null)));
create index message_page on brief.messages(org_id,channel_id,created_at desc,id);
create index message_expiry on brief.messages(expires_at) where expires_at is not null;
create table brief.announcements(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),title text not null,body text not null default '',created_at timestamptz not null default now(),primary key(org_id,id));
create table brief.announcement_reads(org_id uuid not null,announcement_id uuid not null,user_id uuid not null,read_at timestamptz not null default now(),primary key(org_id,announcement_id,user_id),foreign key(org_id,announcement_id) references brief.announcements,foreign key(org_id,user_id) references brief.members);
create table brief.events(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),kind text not null check(kind in ('event','consultation','visit','lesson')),title text not null,starts_at timestamptz not null,ends_at timestamptz check(ends_at>starts_at),primary key(org_id,id));
create table brief.schools(id uuid primary key default gen_random_uuid(),source_key text not null unique,name text not null,district text,address text,latitude numeric check(latitude between -90 and 90),longitude numeric check(longitude between -180 and 180),source_url text not null,checked_at timestamptz not null);
create table brief.visits(org_id uuid not null,id uuid not null default gen_random_uuid(),event_id uuid not null,school_id uuid not null references brief.schools,capacity int check(capacity>0),pupils_count int check(pupils_count>=0),applications_count int check(applications_count>=0),primary key(org_id,id),foreign key(org_id,event_id) references brief.events);
create table brief.visit_signups(org_id uuid not null,visit_id uuid not null,user_id uuid not null,primary key(org_id,visit_id,user_id),foreign key(org_id,visit_id) references brief.visits,foreign key(org_id,user_id) references brief.members);
create table brief.documents(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),provider text not null,external_id text not null,title text not null,classification text not null default 'internal' check(classification in ('public','internal','restricted')),primary key(org_id,id),unique(org_id,provider,external_id));
create table brief.decisions(org_id uuid not null,id uuid not null default gen_random_uuid(),document_id uuid,author_id uuid not null,title text not null,status text not null check(status in ('draft','review','approved','rejected')),primary key(org_id,id),foreign key(org_id,document_id) references brief.documents,foreign key(org_id,author_id) references brief.members);
create table brief.points_ledger(org_id uuid not null,id uuid not null default gen_random_uuid(),user_id uuid not null,task_id uuid not null,rule_key text not null,amount integer not null,created_at timestamptz not null default now(),primary key(org_id,id),unique(org_id,user_id,task_id,rule_key),foreign key(org_id,user_id) references brief.members,foreign key(org_id,task_id) references brief.tasks);
create table brief.invites(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),token_hash text not null unique,expires_at timestamptz not null,used_at timestamptz,primary key(org_id,id));
create table brief.audit_events(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),actor_id uuid,action text not null,object_id uuid,created_at timestamptz not null default now(),primary key(org_id,id));
create table brief.outbox(org_id uuid not null references brief.organizations,id uuid not null default gen_random_uuid(),kind text not null,dedupe_key text not null,payload jsonb not null,attempts int not null default 0,available_at timestamptz not null default now(),processed_at timestamptz,primary key(org_id,id),unique(org_id,dedupe_key));
-- Definer helpers: fixed search path, fully qualified relations, only current auth.uid.
create function brief.is_active(o uuid) returns boolean language sql stable security definer set search_path='' as $$select exists(select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid() and m.state='active')$$;
create function brief.can_moderate(o uuid) returns boolean language sql stable security definer set search_path='' as $$select exists(select 1 from brief.members m where m.org_id=o and m.user_id=auth.uid() and m.state='active' and m.role in ('owner','moderator'))$$;
create function brief.can_read_channel(o uuid,c uuid) returns boolean language sql stable security definer set search_path='' as $$select brief.is_active(o) and exists(select 1 from brief.channels ch where ch.org_id=o and ch.id=c and (exists(select 1 from brief.channel_members cm where cm.org_id=o and cm.channel_id=c and cm.user_id=auth.uid()) or (ch.kind<>'direct' and brief.can_moderate(o))))$$;
revoke all on function brief.is_active(uuid),brief.can_moderate(uuid),brief.can_read_channel(uuid,uuid) from public;
grant execute on function brief.is_active(uuid),brief.can_moderate(uuid),brief.can_read_channel(uuid,uuid) to authenticated;
-- Enable RLS on every table; missing policies deny access. No client write grants.
do $$declare t record;begin for t in select tablename from pg_tables where schemaname='brief' loop execute format('alter table brief.%I enable row level security',t.tablename);end loop;end$$;
create policy org_read on brief.organizations for select to authenticated using(brief.is_active(id));
create policy own_membership on brief.members for select to authenticated using(user_id=auth.uid() or brief.can_moderate(org_id));
create policy own_details on brief.member_details for select to authenticated using(user_id=auth.uid() and brief.is_active(org_id));
create policy direction_read on brief.directions for select to authenticated using(brief.is_active(org_id));
create policy channel_read on brief.channels for select to authenticated using(brief.can_read_channel(org_id,id));
create policy message_read on brief.messages for select to authenticated using(brief.can_read_channel(org_id,channel_id) and (expires_at is null or expires_at>now()));
create policy own_receipts on brief.announcement_reads for select to authenticated using(brief.is_active(org_id) and (user_id=auth.uid() or brief.can_moderate(org_id)));
create policy own_points on brief.points_ledger for select to authenticated using(brief.is_active(org_id) and (user_id=auth.uid() or brief.can_moderate(org_id)));
grant select on brief.organizations,brief.members,brief.member_details,brief.directions,brief.channels,brief.messages,brief.announcement_reads,brief.points_ledger to authenticated;
-- Server API and further scoped task/project policies are required before application use.
commit;
