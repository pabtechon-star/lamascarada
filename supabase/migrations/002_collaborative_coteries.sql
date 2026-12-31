-- ============================================================================
-- MIGRACIÓN 002 — COTERIES COLABORATIVAS Y SISTEMA DE INVITACIONES
-- ============================================================================
-- Segura e idempotente: NO elimina ni trunca datos existentes.
-- Convierte automáticamente todas las Coteries existentes en colaborativas
-- incorporando a su creador original (`owner_id`) como primer integrante.
-- ============================================================================

create extension if not exists "pgcrypto";

-- ============================================================================
-- 1. NUEVAS TABLAS: coterie_members y coterie_invitations
-- ============================================================================
create table if not exists public.coterie_members (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  unique (coterie_id, user_id)
);

create index if not exists idx_coterie_members_coterie_id on public.coterie_members(coterie_id);
create index if not exists idx_coterie_members_user_id on public.coterie_members(user_id);

create table if not exists public.coterie_invitations (
  id uuid primary key default gen_random_uuid(),
  coterie_id uuid not null references public.coteries(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  status text not null default 'active' check (status in ('active', 'used', 'revoked', 'expired')),
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists idx_coterie_invitations_coterie_id on public.coterie_invitations(coterie_id);
create index if not exists idx_coterie_invitations_token_hash on public.coterie_invitations(token_hash);
create index if not exists idx_coterie_invitations_status on public.coterie_invitations(status);

-- ============================================================================
-- 2. MIGRACIÓN SEGURA DE DATOS EXISTENTES
-- ============================================================================
-- Asegurar que todo usuario existente tenga fila en public.profiles
insert into public.profiles (id, email, display_name)
select
  u.id,
  u.email,
  coalesce(nullif(u.raw_user_meta_data ->> 'display_name', ''), split_part(coalesce(u.email, ''), '@', 1), 'Vástago')
from auth.users u
on conflict (id) do nothing;

-- Incorporar automáticamente al creador original de cada Coterie existente como primer integrante
insert into public.coterie_members (coterie_id, user_id, joined_at)
select c.id, c.owner_id, coalesce(c.created_at, now())
from public.coteries c
where c.owner_id is not null
on conflict (coterie_id, user_id) do nothing;

-- ============================================================================
-- 3. TRIGGERS: AUTO-ALTA DEL CREADOR Y PRESERVACIÓN DE owner_id TÉCNICO
-- ============================================================================
create or replace function public.handle_new_coterie_creator()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.coterie_members (coterie_id, user_id, joined_at)
  values (new.id, new.owner_id, coalesce(new.created_at, now()))
  on conflict (coterie_id, user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_coteries_add_creator_member on public.coteries;
create trigger trg_coteries_add_creator_member
  after insert on public.coteries
  for each row execute function public.handle_new_coterie_creator();

create or replace function public.preserve_coterie_owner()
returns trigger
language plpgsql
as $$
begin
  -- Conservar el creador técnico original aunque otro integrante edite la ficha
  new.owner_id := old.owner_id;
  return new;
end;
$$;

drop trigger if exists trg_coteries_preserve_owner on public.coteries;
create trigger trg_coteries_preserve_owner
  before update on public.coteries
  for each row execute function public.preserve_coterie_owner();

-- ============================================================================
-- 4. FUNCIONES AUXILIARES SECURITY DEFINER (SIN RECURSIÓN RLS)
-- ============================================================================
create or replace function public.is_coterie_member(target_coterie_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.coterie_members m
    where m.coterie_id = target_coterie_id
      and m.user_id = auth.uid()
  );
$$;

create or replace function public.shares_coterie_with(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.coterie_members m1
    join public.coterie_members m2 on m1.coterie_id = m2.coterie_id
    where m1.user_id = auth.uid()
      and m2.user_id = target_user_id
  );
$$;

create or replace function public.hash_invite_token(raw_token text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select encode(digest(convert_to(trim(coalesce(raw_token, '')), 'UTF8'), 'sha256'), 'hex');
$$;

create or replace function public.try_parse_uuid(value text)
returns uuid
language plpgsql
immutable
as $$
begin
  if value is null then
    return null;
  end if;
  return value::uuid;
exception when invalid_text_representation then
  return null;
end;
$$;

create or replace function public.can_access_coterie_media(object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, storage
as $$
declare
  folders text[];
  coterie_uuid uuid;
begin
  if auth.uid() is null then
    return false;
  end if;
  folders := storage.foldername(object_name);

  -- Nuevo formato colaborativo: {coterie_id}/{folder}/{filename}
  coterie_uuid := public.try_parse_uuid(folders[1]);
  if coterie_uuid is not null and public.is_coterie_member(coterie_uuid) then
    return true;
  end if;

  -- Formato anterior (compatibilidad): {user_id}/{coterie_id}/{folder}/{filename}
  coterie_uuid := public.try_parse_uuid(folders[2]);
  if coterie_uuid is not null and public.is_coterie_member(coterie_uuid) then
    return true;
  end if;

  -- Respaldo estricto de objetos propios
  if folders[1] = auth.uid()::text then
    return true;
  end if;

  return false;
end;
$$;

-- ============================================================================
-- 5. ACTUALIZAR POLÍTICAS ROW LEVEL SECURITY (RLS)
-- ============================================================================
alter table public.coterie_members enable row level security;
alter table public.coterie_invitations enable row level security;

-- profiles: propio perfil o integrantes con quienes comparte alguna Coterie
drop policy if exists "profiles_select_own" on public.profiles;
drop policy if exists "profiles_select_own_or_shared" on public.profiles;
create policy "profiles_select_own_or_shared" on public.profiles
  for select using (auth.uid() = id or public.shares_coterie_with(id));

-- coteries: todos los integrantes comparten permisos totales
drop policy if exists "coteries_select_own" on public.coteries;
drop policy if exists "coteries_select_member" on public.coteries;
create policy "coteries_select_member" on public.coteries
  for select using (public.is_coterie_member(id));

drop policy if exists "coteries_insert_own" on public.coteries;
drop policy if exists "coteries_insert_member" on public.coteries;
create policy "coteries_insert_member" on public.coteries
  for insert with check (auth.uid() = owner_id);

drop policy if exists "coteries_update_own" on public.coteries;
drop policy if exists "coteries_update_member" on public.coteries;
create policy "coteries_update_member" on public.coteries
  for update using (public.is_coterie_member(id))
  with check (public.is_coterie_member(id));

drop policy if exists "coteries_delete_own" on public.coteries;
drop policy if exists "coteries_delete_member" on public.coteries;
create policy "coteries_delete_member" on public.coteries
  for delete using (public.is_coterie_member(id));

-- Tablas hijas: todos los integrantes leen, crean, modifican y eliminan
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
    execute format('drop policy if exists %I on public.%I', tbl || '_insert_own', tbl);
    execute format('drop policy if exists %I on public.%I', tbl || '_update_own', tbl);
    execute format('drop policy if exists %I on public.%I', tbl || '_delete_own', tbl);

    execute format('drop policy if exists %I on public.%I', tbl || '_select_member', tbl);
    execute format(
      'create policy %I on public.%I for select using (public.is_coterie_member(coterie_id))',
      tbl || '_select_member', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_insert_member', tbl);
    execute format(
      'create policy %I on public.%I for insert with check (public.is_coterie_member(coterie_id))',
      tbl || '_insert_member', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_update_member', tbl);
    execute format(
      'create policy %I on public.%I for update using (public.is_coterie_member(coterie_id)) with check (public.is_coterie_member(coterie_id))',
      tbl || '_update_member', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_delete_member', tbl);
    execute format(
      'create policy %I on public.%I for delete using (public.is_coterie_member(coterie_id))',
      tbl || '_delete_member', tbl
    );
  end loop;
end;
$$;

-- coterie_members: ver integrantes de tus Coteries, salir o gestionar membresías
drop policy if exists "coterie_members_select_member" on public.coterie_members;
create policy "coterie_members_select_member" on public.coterie_members
  for select using (public.is_coterie_member(coterie_id));

drop policy if exists "coterie_members_delete_member" on public.coterie_members;
create policy "coterie_members_delete_member" on public.coterie_members
  for delete using (auth.uid() = user_id or public.is_coterie_member(coterie_id));

-- coterie_invitations: solo integrantes ven las invitaciones de sus Coteries
drop policy if exists "coterie_invitations_select_member" on public.coterie_invitations;
create policy "coterie_invitations_select_member" on public.coterie_invitations
  for select using (public.is_coterie_member(coterie_id));

-- Storage coterie-media: compartido entre todos los integrantes de la Coterie
drop policy if exists "coterie_media_select_own" on storage.objects;
drop policy if exists "coterie_media_insert_own" on storage.objects;
drop policy if exists "coterie_media_update_own" on storage.objects;
drop policy if exists "coterie_media_delete_own" on storage.objects;

drop policy if exists "coterie_media_select_member" on storage.objects;
create policy "coterie_media_select_member" on storage.objects
  for select using (bucket_id = 'coterie-media' and public.can_access_coterie_media(name));

drop policy if exists "coterie_media_insert_member" on storage.objects;
create policy "coterie_media_insert_member" on storage.objects
  for insert with check (bucket_id = 'coterie-media' and public.can_access_coterie_media(name));

drop policy if exists "coterie_media_update_member" on storage.objects;
create policy "coterie_media_update_member" on storage.objects
  for update using (bucket_id = 'coterie-media' and public.can_access_coterie_media(name))
  with check (bucket_id = 'coterie-media' and public.can_access_coterie_media(name));

drop policy if exists "coterie_media_delete_member" on storage.objects;
create policy "coterie_media_delete_member" on storage.objects
  for delete using (bucket_id = 'coterie-media' and public.can_access_coterie_media(name));

-- ============================================================================
-- 6. FUNCIONES RPC SEGURAS Y ATÓMICAS PARA INTEGRANTES E INVITACIONES
-- ============================================================================

-- Listar integrantes de una Coterie con datos públicos del perfil
create or replace function public.list_coterie_members(p_coterie_id uuid)
returns table (
  user_id uuid,
  display_name text,
  email text,
  avatar_url text,
  joined_at timestamptz,
  is_creator boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión para ver los integrantes.';
  end if;
  if not public.is_coterie_member(p_coterie_id) then
    raise exception 'No perteneces a esta Coterie.';
  end if;

  return query
  select
    m.user_id,
    coalesce(nullif(p.display_name, ''), split_part(coalesce(p.email, ''), '@', 1), 'Vástago') as display_name,
    coalesce(p.email, '') as email,
    p.avatar_url,
    m.joined_at,
    (m.user_id = c.owner_id) as is_creator
  from public.coterie_members m
  join public.coteries c on c.id = m.coterie_id
  left join public.profiles p on p.id = m.user_id
  where m.coterie_id = p_coterie_id
  order by (m.user_id = c.owner_id) desc, m.joined_at asc;
end;
$$;

-- Listar invitaciones de una Coterie (sin exponer token_hash)
create or replace function public.list_coterie_invitations(p_coterie_id uuid)
returns table (
  id uuid,
  coterie_id uuid,
  created_by uuid,
  created_by_name text,
  created_at timestamptz,
  expires_at timestamptz,
  status text,
  used_at timestamptz,
  revoked_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión para ver las invitaciones.';
  end if;
  if not public.is_coterie_member(p_coterie_id) then
    raise exception 'No perteneces a esta Coterie.';
  end if;

  -- Actualizar automáticamente invitaciones vencidas
  update public.coterie_invitations inv
  set status = 'expired'
  where inv.coterie_id = p_coterie_id
    and inv.status = 'active'
    and inv.expires_at <= now();

  return query
  select
    inv.id,
    inv.coterie_id,
    inv.created_by,
    coalesce(nullif(p.display_name, ''), split_part(coalesce(p.email, ''), '@', 1), 'Vástago') as created_by_name,
    inv.created_at,
    inv.expires_at,
    inv.status,
    inv.used_at,
    inv.revoked_at
  from public.coterie_invitations inv
  left join public.profiles p on p.id = inv.created_by
  where inv.coterie_id = p_coterie_id
  order by inv.created_at desc;
end;
$$;

-- Crear enlace único de invitación (solo guarda el hash SHA-256 en la BD)
create or replace function public.create_coterie_invitation(
  p_coterie_id uuid,
  p_expires_days integer default 7
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_member_count integer;
  v_days integer;
  v_raw_token text;
  v_token_hash text;
  v_inv public.coterie_invitations%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión para generar invitaciones.';
  end if;

  if not public.is_coterie_member(p_coterie_id) then
    raise exception 'No perteneces a esta Coterie.';
  end if;

  -- Bloqueo de fila para evitar condiciones de carrera con la capacidad máxima
  perform 1 from public.coteries where id = p_coterie_id for update;
  if not found then
    raise exception 'No se encontró la Coterie.';
  end if;

  select count(*) into v_member_count
  from public.coterie_members
  where coterie_id = p_coterie_id;

  if v_member_count >= 6 then
    raise exception 'Esta Coterie ha alcanzado su capacidad máxima de 6 integrantes';
  end if;

  v_days := greatest(1, least(30, coalesce(p_expires_days, 7)));
  v_raw_token := encode(gen_random_bytes(24), 'hex');
  v_token_hash := public.hash_invite_token(v_raw_token);

  insert into public.coterie_invitations (
    coterie_id,
    token_hash,
    created_by,
    expires_at,
    status
  )
  values (
    p_coterie_id,
    v_token_hash,
    auth.uid(),
    now() + make_interval(days => v_days),
    'active'
  )
  returning * into v_inv;

  return jsonb_build_object(
    'id', v_inv.id,
    'coterie_id', v_inv.coterie_id,
    'token', v_raw_token,
    'created_at', v_inv.created_at,
    'expires_at', v_inv.expires_at,
    'status', v_inv.status,
    'member_count', v_member_count,
    'max_members', 6
  );
end;
$$;

-- Revocar enlace de invitación (cualquier integrante puede hacerlo)
create or replace function public.revoke_coterie_invitation(p_invitation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_coterie_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión para revocar invitaciones.';
  end if;

  select coterie_id into v_coterie_id
  from public.coterie_invitations
  where id = p_invitation_id;

  if v_coterie_id is null then
    raise exception 'Invitación no encontrada.';
  end if;

  if not public.is_coterie_member(v_coterie_id) then
    raise exception 'No tienes permiso para revocar esta invitación.';
  end if;

  update public.coterie_invitations
  set status = 'revoked', revoked_at = now()
  where id = p_invitation_id
    and status = 'active';

  return true;
end;
$$;

-- Previsualizar invitación de forma segura SIN filtrar datos privados de la Coterie
create or replace function public.preview_coterie_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_inv public.coterie_invitations%rowtype;
  v_coterie_name text;
  v_inviter_name text;
  v_member_count integer;
  v_already_member boolean := false;
begin
  if p_token is null or length(trim(p_token)) < 16 then
    return jsonb_build_object(
      'valid', false,
      'status', 'invalid',
      'reason', 'El enlace de invitación no es válido.'
    );
  end if;

  v_hash := public.hash_invite_token(p_token);

  select * into v_inv
  from public.coterie_invitations
  where token_hash = v_hash;

  if not found then
    return jsonb_build_object(
      'valid', false,
      'status', 'invalid',
      'reason', 'El enlace de invitación no existe o ya no es válido.'
    );
  end if;

  if v_inv.status = 'active' and v_inv.expires_at <= now() then
    update public.coterie_invitations set status = 'expired' where id = v_inv.id;
    v_inv.status := 'expired';
  end if;

  select coalesce(nullif(c.name, ''), 'Coterie sin nombre') into v_coterie_name
  from public.coteries c
  where c.id = v_inv.coterie_id;

  select coalesce(nullif(p.display_name, ''), split_part(coalesce(p.email, ''), '@', 1), 'Vástago')
  into v_inviter_name
  from public.profiles p
  where p.id = v_inv.created_by;

  select count(*) into v_member_count
  from public.coterie_members
  where coterie_id = v_inv.coterie_id;

  if auth.uid() is not null then
    select exists (
      select 1 from public.coterie_members
      where coterie_id = v_inv.coterie_id and user_id = auth.uid()
    ) into v_already_member;
  end if;

  if v_inv.status = 'revoked' then
    return jsonb_build_object(
      'valid', false,
      'status', 'revoked',
      'reason', 'Esta invitación ha sido revocada.',
      'coterie_name', v_coterie_name,
      'inviter_name', coalesce(v_inviter_name, 'Vástago'),
      'member_count', v_member_count,
      'max_members', 6
    );
  end if;

  if v_inv.status = 'expired' then
    return jsonb_build_object(
      'valid', false,
      'status', 'expired',
      'reason', 'Esta invitación ha expirado.',
      'coterie_name', v_coterie_name,
      'inviter_name', coalesce(v_inviter_name, 'Vástago'),
      'member_count', v_member_count,
      'max_members', 6,
      'expires_at', v_inv.expires_at
    );
  end if;

  if v_inv.status = 'used' then
    return jsonb_build_object(
      'valid', false,
      'status', 'used',
      'reason', 'Esta invitación ya fue utilizada.',
      'coterie_name', v_coterie_name,
      'inviter_name', coalesce(v_inviter_name, 'Vástago'),
      'member_count', v_member_count,
      'max_members', 6
    );
  end if;

  if v_already_member then
    return jsonb_build_object(
      'valid', false,
      'status', 'already_member',
      'reason', 'Ya formas parte de esta Coterie.',
      'coterie_id', v_inv.coterie_id,
      'coterie_name', v_coterie_name,
      'inviter_name', coalesce(v_inviter_name, 'Vástago'),
      'member_count', v_member_count,
      'max_members', 6,
      'expires_at', v_inv.expires_at,
      'already_member', true
    );
  end if;

  if v_member_count >= 6 then
    return jsonb_build_object(
      'valid', false,
      'status', 'full',
      'reason', 'Esta Coterie ha alcanzado su capacidad máxima de 6 integrantes',
      'coterie_name', v_coterie_name,
      'inviter_name', coalesce(v_inviter_name, 'Vástago'),
      'member_count', v_member_count,
      'max_members', 6,
      'expires_at', v_inv.expires_at
    );
  end if;

  return jsonb_build_object(
    'valid', true,
    'status', 'active',
    'coterie_name', v_coterie_name,
    'inviter_name', coalesce(v_inviter_name, 'Vástago'),
    'member_count', v_member_count,
    'max_members', 6,
    'expires_at', v_inv.expires_at,
    'already_member', false
  );
end;
$$;

-- Aceptar invitación de forma atómica (previene condiciones de carrera en el 6.º lugar)
create or replace function public.accept_coterie_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
  v_inv public.coterie_invitations%rowtype;
  v_coterie public.coteries%rowtype;
  v_member_count integer;
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión para aceptar esta invitación.';
  end if;

  if p_token is null or length(trim(p_token)) < 16 then
    raise exception 'El enlace de invitación no es válido.';
  end if;

  v_hash := public.hash_invite_token(p_token);

  select * into v_inv
  from public.coterie_invitations
  where token_hash = v_hash
  for update;

  if not found then
    raise exception 'El enlace de invitación no existe o ya no es válido.';
  end if;

  if v_inv.status = 'revoked' then
    raise exception 'Esta invitación ha sido revocada.';
  end if;

  if v_inv.status = 'used' then
    raise exception 'Esta invitación ya fue utilizada.';
  end if;

  if v_inv.status = 'expired' or v_inv.expires_at <= now() then
    update public.coterie_invitations set status = 'expired' where id = v_inv.id;
    raise exception 'Esta invitación ha expirado.';
  end if;

  -- Bloqueo atómico de la fila coteries para evitar que dos personas ocupen el lugar 6 simultáneamente
  select * into v_coterie
  from public.coteries
  where id = v_inv.coterie_id
  for update;

  if not found then
    raise exception 'La Coterie asociada ya no existe.';
  end if;

  if exists (
    select 1 from public.coterie_members
    where coterie_id = v_inv.coterie_id and user_id = auth.uid()
  ) then
    raise exception 'Ya formas parte de esta Coterie.';
  end if;

  select count(*) into v_member_count
  from public.coterie_members
  where coterie_id = v_inv.coterie_id;

  if v_member_count >= 6 then
    raise exception 'Esta Coterie ha alcanzado su capacidad máxima de 6 integrantes';
  end if;

  -- Asegurar que el usuario tenga perfil
  insert into public.profiles (id, email, display_name)
  select
    u.id,
    u.email,
    coalesce(nullif(u.raw_user_meta_data ->> 'display_name', ''), split_part(coalesce(u.email, ''), '@', 1), 'Vástago')
  from auth.users u
  where u.id = auth.uid()
  on conflict (id) do nothing;

  insert into public.coterie_members (coterie_id, user_id, joined_at)
  values (v_inv.coterie_id, auth.uid(), now());

  update public.coterie_invitations
  set status = 'used',
      used_by = auth.uid(),
      used_at = now()
  where id = v_inv.id;

  return jsonb_build_object(
    'coterie_id', v_coterie.id,
    'coterie_name', coalesce(nullif(v_coterie.name, ''), 'Coterie sin nombre'),
    'member_count', v_member_count + 1,
    'max_members', 6
  );
end;
$$;

-- Abandonar voluntariamente una Coterie sin eliminar los datos compartidos
create or replace function public.leave_coterie(p_coterie_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  if not public.is_coterie_member(p_coterie_id) then
    raise exception 'No perteneces a esta Coterie.';
  end if;

  delete from public.coterie_members
  where coterie_id = p_coterie_id
    and user_id = auth.uid();

  return true;
end;
$$;

-- Administrar integrantes: retirar a otro integrante sin borrar la Coterie
create or replace function public.remove_coterie_member(p_coterie_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  if not public.is_coterie_member(p_coterie_id) then
    raise exception 'No perteneces a esta Coterie.';
  end if;

  delete from public.coterie_members
  where coterie_id = p_coterie_id
    and user_id = p_user_id;

  return true;
end;
$$;

-- Permisos de ejecución explícitos
grant execute on function public.preview_coterie_invitation(text) to anon, authenticated;
grant execute on function public.accept_coterie_invitation(text) to authenticated;
grant execute on function public.create_coterie_invitation(uuid, integer) to authenticated;
grant execute on function public.revoke_coterie_invitation(uuid) to authenticated;
grant execute on function public.list_coterie_members(uuid) to authenticated;
grant execute on function public.list_coterie_invitations(uuid) to authenticated;
grant execute on function public.leave_coterie(uuid) to authenticated;
grant execute on function public.remove_coterie_member(uuid, uuid) to authenticated;

-- ============================================================================
-- 7. PUBLICACIÓN SUPABASE REALTIME
-- ============================================================================
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'coterie_members',
    'coterie_invitations'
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
