-- Idempotent setup for task-completion Web Push subscriptions.
-- Run this in the Supabase SQL Editor if app_push_subscriptions is not already present.
create extension if not exists pgcrypto;

create table if not exists public.app_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.platform_users(id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists app_push_subscriptions_endpoint_uidx
  on public.app_push_subscriptions(endpoint);
create index if not exists app_push_subscriptions_user_idx
  on public.app_push_subscriptions(user_id);

alter table public.app_push_subscriptions enable row level security;
revoke all on public.app_push_subscriptions from anon, authenticated;
