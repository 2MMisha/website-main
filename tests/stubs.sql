-- What Supabase has and PGlite lacks, just enough to load the migrations.
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema extensions;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
-- Older projects hand new tables and functions to anon and authenticated: the migrations must take them back.
-- New projects hand nothing to anyone, service_role included: the migrations must grant what is needed.
alter default privileges in schema public grant execute on functions to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;

create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id serial, bucket_id text);
alter table storage.objects enable row level security;

create schema vault;
create table vault.secrets (name text primary key, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(p_secret text, p_name text, p_description text default '') returns void
language sql as $$ insert into vault.secrets values (p_name, p_secret) $$;

create schema net;
create table net.calls (id serial, url text, at timestamptz default now());
create table net.broken (yes boolean);
create function net.http_post(url text, body jsonb default '{}') returns bigint language plpgsql as $$
begin
  if exists (select 1 from net.broken) then raise exception 'network down'; end if;
  insert into net.calls (url) values (url);
  return 1;
end $$;

create schema cron;
create table cron.job (name text primary key, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns bigint
language sql as $$ insert into cron.job values (n, s, c) on conflict (name) do update set schedule = s, command = c; select 1::bigint $$;
