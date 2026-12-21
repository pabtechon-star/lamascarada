-- ============================================================================
-- VAMPIRO: LA MASCARADA — FICHA DE COTERIE
-- Esquema completo de base de datos PostgreSQL para Supabase
-- ============================================================================
-- Incluye:
--   1. Tablas: profiles, coteries, domains, advantages, flaws, backgrounds,
--      kindred, kindred_opinions, domain_photos, notes
--   2. Relaciones, restricciones e índices
--   3. Triggers para updated_at y creación automática de perfil
--   4. Row Level Security (RLS) en todas las tablas privadas
--   5. Bucket de Storage 'coterie-media' con políticas RLS
--   6. Publicación de Supabase Realtime
-- ============================================================================

-- Extensión para UUIDs
create extension if not exists "pgcrypto";

-- ============================================================================
-- 1. FUNCIÓN UTILITARIA PARA updated_at
-- ============================================================================
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================================
-- 2. TABLA: profiles (información de usuarios)
-- ============================================================================
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique,
  display_name text not null default '',
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.handle_updated_at();

-- Crear perfil automáticamente al registrar un usuario en Auth
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- 3. TABLA: coteries (información general de cada Coterie)
-- ============================================================================
create table if not exists public.coteries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',
  coterie_type text not null default '',
  objectives text not null default '',
  other_traits text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_coteries_owner_id on public.coteries(owner_id);
create index if not exists idx_coteries_updated_at on public.coteries(updated_at desc);

drop trigger if exists trg_coteries_updated_at on public.coteries;
create trigger trg_coteries_updated_at
  before update on public.coteries
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 4. TABLA: domains (Chasse, Lien y Portillon)
-- ============================================================================
create table if not exists public.domains (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  domain_type text not null check (domain_type in ('chasse', 'lien', 'portillon')),
  level smallint not null default 0 check (level between 0 and 5),
  description text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id, domain_type)
);

create index if not exists idx_domains_coterie_id on public.domains(coterie_id);

drop trigger if exists trg_domains_updated_at on public.domains;
create trigger trg_domains_updated_at
  before update on public.domains
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 5. TABLA: advantages (5 espacios de ventajas + detalles compartidos)
-- ============================================================================
create table if not exists public.advantages (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  slot_index smallint not null check (slot_index between 1 and 5),
  name text not null default '',
  level smallint not null default 0 check (level between 0 and 5),
  details text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id, slot_index)
);

create index if not exists idx_advantages_coterie_id on public.advantages(coterie_id);

drop trigger if exists trg_advantages_updated_at on public.advantages;
create trigger trg_advantages_updated_at
  before update on public.advantages
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 6. TABLA: flaws (5 espacios de defectos + detalles compartidos)
-- ============================================================================
create table if not exists public.flaws (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  slot_index smallint not null check (slot_index between 1 and 5),
  name text not null default '',
  level smallint not null default 0 check (level between 0 and 5),
  details text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id, slot_index)
);

create index if not exists idx_flaws_coterie_id on public.flaws(coterie_id);

drop trigger if exists trg_flaws_updated_at on public.flaws;
create trigger trg_flaws_updated_at
  before update on public.flaws
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 7. TABLA: backgrounds (cuadrícula 3x3 = 9 trasfondos)
-- ============================================================================
create table if not exists public.backgrounds (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  slot_index smallint not null check (slot_index between 1 and 9),
  name text not null default '',
  level smallint not null default 0 check (level between 0 and 5),
  details text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id, slot_index)
);

create index if not exists idx_backgrounds_coterie_id on public.backgrounds(coterie_id);

drop trigger if exists trg_backgrounds_updated_at on public.backgrounds;
create trigger trg_backgrounds_updated_at
  before update on public.backgrounds
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 8. TABLA: kindred (5 vástagos)
-- ============================================================================
create table if not exists public.kindred (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  slot_index smallint not null check (slot_index between 1 and 5),
  name text not null default '',
  nickname text not null default '',
  generation text not null default '',
  clan text not null default '',
  title text not null default '',
  player text not null default '',
  portrait_path text,
  portrait_url text,
  updated_at timestamptz not null default now(),
  unique (coterie_id, slot_index)
);

create index if not exists idx_kindred_coterie_id on public.kindred(coterie_id);

drop trigger if exists trg_kindred_updated_at on public.kindred;
create trigger trg_kindred_updated_at
  before update on public.kindred
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 9. TABLA: kindred_opinions (opiniones entre los 5 vástagos)
-- ============================================================================
create table if not exists public.kindred_opinions (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  from_slot smallint not null check (from_slot between 1 and 5),
  to_slot smallint not null check (to_slot between 1 and 5 and to_slot <> from_slot),
  opinion text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id, from_slot, to_slot)
);

create index if not exists idx_kindred_opinions_coterie_id on public.kindred_opinions(coterie_id);

drop trigger if exists trg_kindred_opinions_updated_at on public.kindred_opinions;
create trigger trg_kindred_opinions_updated_at
  before update on public.kindred_opinions
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 10. TABLA: domain_photos (8 espacios fotográficos: 3 + 3 + 2 según PDF)
-- ============================================================================
create table if not exists public.domain_photos (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  slot_index smallint not null check (slot_index between 1 and 8),
  storage_path text,
  image_url text,
  caption text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id, slot_index)
);

create index if not exists idx_domain_photos_coterie_id on public.domain_photos(coterie_id);

drop trigger if exists trg_domain_photos_updated_at on public.domain_photos;
create trigger trg_domain_photos_updated_at
  before update on public.domain_photos
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 11. TABLA: notes (notas generales + bloques de detalles de ventajas/defectos)
-- ============================================================================
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  content text not null default '',
  advantages_details text not null default '',
  flaws_details text not null default '',
  updated_at timestamptz not null default now(),
  unique (coterie_id)
);

create index if not exists idx_notes_coterie_id on public.notes(coterie_id);

drop trigger if exists trg_notes_updated_at on public.notes;
create trigger trg_notes_updated_at
  before update on public.notes
  for each row execute function public.handle_updated_at();

-- ============================================================================
-- 12. FUNCIÓN AUXILIAR DE PROPIEDAD PARA RLS
-- ============================================================================
create or replace function public.is_coterie_owner(target_coterie_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.coteries c
    where c.id = target_coterie_id
      and c.owner_id = auth.uid()
  );
$$;

-- ============================================================================
-- 13. ROW LEVEL SECURITY (RLS)
-- ============================================================================
alter table public.profiles enable row level security;
alter table public.coteries enable row level security;
alter table public.domains enable row level security;
alter table public.advantages enable row level security;
alter table public.flaws enable row level security;
alter table public.backgrounds enable row level security;
alter table public.kindred enable row level security;
alter table public.kindred_opinions enable row level security;
alter table public.domain_photos enable row level security;
alter table public.notes enable row level security;

-- profiles
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

-- coteries
drop policy if exists "coteries_select_own" on public.coteries;
create policy "coteries_select_own" on public.coteries
  for select using (auth.uid() = owner_id);

drop policy if exists "coteries_insert_own" on public.coteries;
create policy "coteries_insert_own" on public.coteries
  for insert with check (auth.uid() = owner_id);

drop policy if exists "coteries_update_own" on public.coteries;
create policy "coteries_update_own" on public.coteries
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

drop policy if exists "coteries_delete_own" on public.coteries;
create policy "coteries_delete_own" on public.coteries
  for delete using (auth.uid() = owner_id);

-- Políticas para todas las tablas hijas basadas en is_coterie_owner(coterie_id)
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'domains',
    'advantages',
    'flaws',
    'backgrounds',
    'kindred',
    'kindred_opinions',
    'domain_photos',
    'notes'
  ] loop
    execute format('drop policy if exists %I on public.%I', tbl || '_select_own', tbl);
    execute format(
      'create policy %I on public.%I for select using (public.is_coterie_owner(coterie_id))',
      tbl || '_select_own', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_insert_own', tbl);
    execute format(
      'create policy %I on public.%I for insert with check (public.is_coterie_owner(coterie_id))',
      tbl || '_insert_own', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_update_own', tbl);
    execute format(
      'create policy %I on public.%I for update using (public.is_coterie_owner(coterie_id)) with check (public.is_coterie_owner(coterie_id))',
      tbl || '_update_own', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_delete_own', tbl);
    execute format(
      'create policy %I on public.%I for delete using (public.is_coterie_owner(coterie_id))',
      tbl || '_delete_own', tbl
    );
  end loop;
end;
$$;

-- ============================================================================
-- 14. SUPABASE STORAGE — BUCKET 'coterie-media' Y POLÍTICAS
-- ============================================================================
-- Ruta esperada por objeto: {user_id}/{coterie_id}/{folder}/{filename}
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'coterie-media',
  'coterie-media',
  false,
  10485760, -- 10 MB
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
  set file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "coterie_media_select_own" on storage.objects;
create policy "coterie_media_select_own" on storage.objects
  for select using (
    bucket_id = 'coterie-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "coterie_media_insert_own" on storage.objects;
create policy "coterie_media_insert_own" on storage.objects
  for insert with check (
    bucket_id = 'coterie-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "coterie_media_update_own" on storage.objects;
create policy "coterie_media_update_own" on storage.objects
  for update using (
    bucket_id = 'coterie-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  ) with check (
    bucket_id = 'coterie-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "coterie_media_delete_own" on storage.objects;
create policy "coterie_media_delete_own" on storage.objects
  for delete using (
    bucket_id = 'coterie-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================================================
-- 15. SUPABASE REALTIME
-- ============================================================================
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'coteries',
    'domains',
    'advantages',
    'flaws',
    'backgrounds',
    'kindred',
    'kindred_opinions',
    'domain_photos',
    'notes'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end;
$$;
