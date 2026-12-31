
-- VIRAL ENGINE AI
-- FINAL DATABASE MIGRATION V1

create extension if not exists pgcrypto;

-- USER PROFILES
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  preferred_language text default 'both',
  created_at timestamptz default now()
);

-- VIDEO PROJECTS
create table if not exists public.video_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  original_filename text not null,
  storage_path text not null,
  file_size bigint,
  duration_seconds numeric,
  language text,
  category text,
  transcript text,
  analysis jsonb default '{}'::jsonb,
  status text default 'uploaded'
    check(status in ('uploaded','queued','processing','completed','failed')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- GENERATED CONTENT
create table if not exists public.generated_content (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  video_id uuid not null references public.video_projects(id) on delete cascade,
  platform text not null
    check(platform in ('youtube','facebook','instagram')),
  title text,
  caption text,
  description text,
  hashtags text[] default '{}',
  keywords text[] default '{}',
  thumbnail_text text,
  pinned_comment text,
  created_at timestamptz default now()
);

-- ENABLE SECURITY
alter table public.profiles enable row level security;
alter table public.video_projects enable row level security;
alter table public.generated_content enable row level security;

-- REMOVE OLD POLICIES IF PRESENT
drop policy if exists "profile owner read" on public.profiles;
drop policy if exists "profile owner update" on public.profiles;
drop policy if exists "video owner all" on public.video_projects;
drop policy if exists "content owner all" on public.generated_content;

-- PROFILE SECURITY
create policy "profile owner read"
on public.profiles for select
to authenticated
using (id = (select auth.uid()));

create policy "profile owner update"
on public.profiles for update
to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

-- VIDEO SECURITY
create policy "video owner all"
on public.video_projects for all
to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

-- CONTENT SECURITY
create policy "content owner all"
on public.generated_content for all
to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

-- PRIVATE VIDEO STORAGE
insert into storage.buckets
(id, name, public, file_size_limit)
values
('viral-videos', 'viral-videos', false, 2147483648)
on conflict (id) do nothing;

drop policy if exists "video storage insert own folder" on storage.objects;
drop policy if exists "video storage read own folder" on storage.objects;
drop policy if exists "video storage delete own folder" on storage.objects;

create policy "video storage insert own folder"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'viral-videos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "video storage read own folder"
on storage.objects for select
to authenticated
using (
  bucket_id = 'viral-videos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "video storage delete own folder"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'viral-videos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

-- PERFORMANCE INDEXES
create index if not exists idx_video_user
on public.video_projects(user_id);

create index if not exists idx_content_user
on public.generated_content(user_id);

create index if not exists idx_content_video
on public.generated_content(video_id);
