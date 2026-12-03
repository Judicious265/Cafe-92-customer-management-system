-- 005: Customer authentication support (Phase 5).
-- All tables here are server-only: RLS is enabled with NO policies, so the anon and
-- authenticated API roles can never read them. Only the service role (our server code) can.

-- 1. Input constraints on customers (defence in depth; the app validates first)
alter table customers
  add constraint customers_nickname_format check (nickname ~ '^[A-Za-z0-9_.-]{3,20}$'),
  add constraint customers_phone_format check (phone ~ '^\+265[89][0-9]{8}$');

-- Exact, case-insensitive nickname lookups (ilike would treat "_" in a nickname as a wildcard).
alter table customers add column nickname_lower text generated always as (lower(nickname)) stored;

-- 2. Revocable login sessions. Only a keyed hash of the cookie token is stored.
create table customer_sessions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  token_hash text unique not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index customer_sessions_customer_idx on customer_sessions (customer_id);

-- 3. One-time SMS codes for phone verification and account recovery.
create table phone_otps (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete cascade,
  purpose text not null check (purpose in ('verify_phone', 'recover')),
  phone text not null,
  code_hash text not null,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index phone_otps_lookup_idx on phone_otps (customer_id, purpose, created_at desc);

-- 4. Fixed-window rate limiting, atomic in one statement.
create table rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  hits int not null default 0
);

create or replace function hit_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare h int;
begin
  insert into rate_limits as r (key, window_start, hits) values (p_key, now(), 1)
  on conflict (key) do update set
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds)
                        then now() else r.window_start end,
    hits = case when r.window_start < now() - make_interval(secs => p_window_seconds)
                then 1 else r.hits + 1 end
  returning hits into h;

  if random() < 0.01 then  -- occasional housekeeping
    delete from rate_limits where window_start < now() - interval '1 day';
  end if;
  return h <= p_limit;
end $$;

alter table customer_sessions enable row level security;
alter table phone_otps enable row level security;
alter table rate_limits enable row level security;

-- 5. Functions are callable through the public API by default in Supabase. These must not be:
--    anyone could otherwise burn order numbers or poke the rate limiter.
revoke execute on function hit_rate_limit(text, int, int) from public, anon, authenticated;
revoke execute on function next_order_number() from public, anon, authenticated;
grant execute on function hit_rate_limit(text, int, int) to service_role;
grant execute on function next_order_number() to service_role;
