-- ONLY disposable local cluster: a shape fixture, NOT a real Neon session.
do $$begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or to_regnamespace('neon_auth') is not null or exists(select from auth.users) then
    raise exception 'disposable identity fixture required';
  end if;
end$$;
create schema neon_auth;
create table neon_auth."user"(id uuid primary key,email text,"emailVerified" boolean);
revoke all on schema neon_auth from public,authenticated;
\ir ../neon/034_identity_projection.sql
begin;
do $test$
declare u uuid:=gen_random_uuid(); missing uuid:=gen_random_uuid(); t timestamptz;
begin
  if brief.neon_project_identity(missing) then raise exception 'missing identity projected'; end if;
  insert into neon_auth."user" values(u,'qa@example.invalid',false);
  if brief.neon_project_identity(u) then raise exception 'unverified identity projected'; end if;
  update neon_auth."user" set "emailVerified"=true where id=u;
  if not brief.neon_project_identity(u) then raise exception 'verified identity missing'; end if;
  select email_confirmed_at into t from auth.users where id=u;
  if not brief.neon_project_identity(u) then raise exception 'repeat projection failed'; end if;
  if (select email_confirmed_at from auth.users where id=u) is distinct from t then
    raise exception 'projection not idempotent';
  end if;
  perform set_config('request.jwt.claim.sub',u::text,true);
  execute 'set local role authenticated';
  if not brief.verified_identity() then raise exception 'verified identity denied'; end if;
  begin
    perform brief.neon_project_identity(u);
    raise exception 'client may project arbitrary identity';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  update neon_auth."user" set email='changed@example.invalid' where id=u;
  if brief.verified_identity() then raise exception 'stale email accepted'; end if;
  -- A STABLE reader uses the snapshot of its calling SQL statement.
  -- Project first, then verify in a separate statement, as the server must do.
  if not brief.neon_project_identity(u) then raise exception 'email reprojection failed'; end if;
  if not brief.verified_identity() then raise exception 'verified email update failed'; end if;
  update neon_auth."user" set "emailVerified"=false where id=u;
  if brief.verified_identity() then raise exception 'revoked verification accepted'; end if;
  if brief.neon_project_identity(u) then raise exception 'revoked user projected'; end if;
  delete from neon_auth."user" where id=u;
  if brief.verified_identity() then raise exception 'deleted managed identity accepted'; end if;
  if (select count(*) from auth.users where id=u)<>1 then raise exception 'legacy FK identity unexpectedly deleted'; end if;
end $test$;
rollback;
do $$begin
  if exists(select from auth.users) or exists(select from neon_auth."user")
     or has_function_privilege('authenticated','brief.neon_project_identity(uuid)','EXECUTE') then
    raise exception 'projection fixture or privilege leak';
  end if;
end$$;
\echo PASS Neon identity projection fixture, no client execute, revocation and email change
