-- ONLY for empty disposable PostgreSQL QA database, NEVER for production Supabase.
CREATE SCHEMA auth;
CREATE ROLE authenticated NOLOGIN;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
REVOKE ALL ON SCHEMA auth FROM public;
GRANT USAGE ON SCHEMA auth TO authenticated;
REVOKE ALL ON FUNCTION auth.uid() FROM public;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
