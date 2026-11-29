-- HomeBox backend schema for Supabase (Postgres + Auth + Realtime + Storage).
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- Design
--   entities : current state of every synced record (one row per entity, JSON document)
--   events   : append-only, totally ordered log. Inserting a row here IS the broadcast:
--              Realtime delivers it to every device subscribed to that house_id.
--   house_members : authorisation source of truth, maintained by the functions below.
--
-- Clients never write tables directly. All writes go through SECURITY DEFINER functions
-- that check membership and role, so the public anon key in the browser grants nothing.

create table if not exists public.house_members (
  house_id uuid not null,
  user_id  uuid not null references auth.users (id) on delete cascade,
  role     text not null check (role in ('owner', 'admin', 'member')),
  status   text not null default 'active' check (status in ('active', 'removed')),
  primary key (house_id, user_id)
);

create table if not exists public.entities (
  type       text not null,
  id         uuid not null,
  house_id   uuid not null,
  version    integer not null default 1,
  data       jsonb not null,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (type, id)
);
create index if not exists entities_house on public.entities (house_id);
create index if not exists entities_invite_code on public.entities ((data ->> 'code')) where type = 'invite';

create table if not exists public.events (
  seq            bigint generated always as identity primary key,
  id             uuid not null unique,          -- client event id: dedup + idempotent retries
  house_id       uuid not null,
  entity_type    text not null,
  entity_id      uuid not null,
  op             text not null check (op in ('upsert', 'delete', 'adjust')),
  patch          jsonb not null default '{}'::jsonb,
  base_version   integer not null default 0,
  entity_version integer not null,
  merged         boolean not null default false,
  actor_id       uuid not null,
  client_id      text not null,
  created_at     timestamptz not null default now()
);
create index if not exists events_house_seq on public.events (house_id, seq);

-- ---------- helpers ----------

create or replace function public.member_role(p_house uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from house_members where house_id = p_house and user_id = auth.uid() and status = 'active';
$$;

create or replace function public.is_member(p_house uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.member_role(p_house) is not null;
$$;

-- ---------- row level security: members may read, nobody may write directly ----------

alter table public.house_members enable row level security;
alter table public.entities enable row level security;
alter table public.events enable row level security;

drop policy if exists members_read on public.house_members;
create policy members_read on public.house_members for select using (public.is_member(house_id));

drop policy if exists entities_read on public.entities;
create policy entities_read on public.entities for select using (public.is_member(house_id));

drop policy if exists events_read on public.events;
create policy events_read on public.events for select using (public.is_member(house_id));

revoke insert, update, delete on public.house_members, public.entities, public.events from anon, authenticated;

-- ---------- create a house ----------

create or replace function public.create_house(p_house jsonb, p_owner jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_house uuid := (p_house ->> 'id')::uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  if exists (select 1 from entities where type = 'house' and id = v_house) then return; end if;
  insert into house_members (house_id, user_id, role) values (v_house, auth.uid(), 'owner');
  insert into entities (type, id, house_id, version, data)
  values ('house', v_house, v_house, 1, p_house || jsonb_build_object('version', 1)),
         ('member', (p_owner ->> 'id')::uuid, v_house, 1,
          p_owner || jsonb_build_object('version', 1, 'userId', auth.uid(), 'role', 'owner', 'status', 'active'));
end $$;

-- ---------- push an event (the only write path for house data) ----------
-- Mirrors src/domain/sync.ts:
--   upsert : field-level last-writer-wins in arrival order; rejected on a tombstone unless it restores
--   adjust : numeric deltas (concurrent quantity changes all count), clamped at 0
--   delete : sets the tombstone
create or replace function public.push_event(p_event jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id      uuid := (p_event ->> 'id')::uuid;
  v_house   uuid := (p_event ->> 'houseId')::uuid;
  v_type    text := p_event ->> 'entityType';
  v_entity  uuid := (p_event ->> 'entityId')::uuid;
  v_op      text := p_event ->> 'op';
  v_patch   jsonb := coalesce(p_event -> 'patch', '{}'::jsonb);
  v_base    integer := coalesce((p_event ->> 'baseVersion')::integer, 0);
  v_role    text;
  v_cur     entities%rowtype;
  v_prev    events%rowtype;
  v_data    jsonb;
  v_version integer;
  v_merged  boolean := false;
  v_seq     bigint;
  v_now     timestamptz := now();
  k         text;
  v         jsonb;
begin
  if auth.uid() is null or auth.uid() <> (p_event ->> 'actorId')::uuid then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  -- Idempotency: a retried event returns its original result.
  select * into v_prev from events where id = v_id;
  if found then
    return jsonb_build_object('status', 'ok', 'seq', v_prev.seq, 'entityVersion', v_prev.entity_version, 'merged', v_prev.merged);
  end if;

  v_role := member_role(v_house);
  if v_role is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'forbidden', 'message', 'You are no longer a member of this house.');
  end if;
  if v_role = 'member' and (v_type in ('member', 'invite') or (v_type = 'house' and v_op = 'delete')) then
    -- A member may still leave: set their own membership to "removed".
    if not (v_type = 'member' and v_op = 'upsert' and v_patch ->> 'status' = 'removed'
            and exists (select 1 from entities where type = 'member' and id = v_entity and data ->> 'userId' = auth.uid()::text)) then
      return jsonb_build_object('status', 'rejected', 'reason', 'forbidden', 'message', 'Only owners and admins can do that.');
    end if;
  end if;
  -- Nobody can grant or take the owner role through an event.
  if v_type = 'member' and (v_patch ->> 'role' = 'owner') then
    return jsonb_build_object('status', 'rejected', 'reason', 'forbidden', 'message', 'The owner role cannot be changed.');
  end if;

  select * into v_cur from entities where type = v_type and id = v_entity for update;

  if not found then
    if v_op <> 'upsert' then return jsonb_build_object('status', 'rejected', 'reason', 'missing'); end if;
    if (v_patch ->> 'houseId')::uuid is distinct from v_house or v_patch ->> 'id' is null then
      return jsonb_build_object('status', 'rejected', 'reason', 'invalid');
    end if;
    v_version := 1;
    v_data := v_patch || jsonb_build_object('version', 1);
    insert into entities (type, id, house_id, version, data, deleted_at, updated_at)
    values (v_type, v_entity, v_house, 1, v_data, nullif(v_data ->> 'deletedAt', '')::timestamptz, v_now);
  else
    if v_cur.house_id <> v_house then return jsonb_build_object('status', 'rejected', 'reason', 'forbidden', 'message', 'Wrong house.'); end if;
    if v_type = 'member' and v_cur.data ->> 'role' = 'owner' and v_op <> 'adjust'
       and (v_op = 'delete' or v_patch ? 'status' or v_patch ? 'role') then
      return jsonb_build_object('status', 'rejected', 'reason', 'forbidden', 'message', 'The owner cannot be removed.');
    end if;
    v_version := v_cur.version + 1;
    v_merged := v_op = 'upsert' and v_base < v_cur.version;
    if v_op = 'upsert' then
      if v_cur.deleted_at is not null and not (v_patch ? 'deletedAt' and v_patch -> 'deletedAt' = 'null'::jsonb) then
        return jsonb_build_object('status', 'rejected', 'reason', 'deleted');
      end if;
      v_data := v_cur.data || v_patch;
    elsif v_op = 'delete' then
      v_data := v_cur.data || jsonb_build_object('deletedAt', to_jsonb(v_now));
    else -- adjust
      if v_cur.deleted_at is not null then return jsonb_build_object('status', 'rejected', 'reason', 'deleted'); end if;
      v_data := v_cur.data;
      for k, v in select * from jsonb_each(v_patch) loop
        v_data := jsonb_set(v_data, array[k], to_jsonb(greatest(0, coalesce((v_data ->> k)::numeric, 0) + (v #>> '{}')::numeric)));
      end loop;
    end if;
    v_data := v_data || jsonb_build_object('version', v_version, 'updatedAt', to_jsonb(v_now), 'updatedBy', auth.uid());
    update entities
       set data = v_data, version = v_version, updated_at = v_now,
           deleted_at = case when jsonb_typeof(v_data -> 'deletedAt') = 'string' then (v_data ->> 'deletedAt')::timestamptz else null end
     where type = v_type and id = v_entity;
  end if;

  -- Keep the authorisation table in step with member entities.
  if v_type = 'member' then
    insert into house_members (house_id, user_id, role, status)
    values (v_house, (v_data ->> 'userId')::uuid, v_data ->> 'role',
            case when v_op = 'delete' then 'removed' else coalesce(v_data ->> 'status', 'active') end)
    on conflict (house_id, user_id) do update set role = excluded.role, status = excluded.status
    where house_members.role <> 'owner';
  end if;

  insert into events (id, house_id, entity_type, entity_id, op, patch, base_version, entity_version, merged, actor_id, client_id, created_at)
  values (v_id, v_house, v_type, v_entity, v_op, v_patch, v_base, v_version, v_merged, auth.uid(), coalesce(p_event ->> 'clientId', ''), v_now)
  returning seq into v_seq;

  return jsonb_build_object('status', 'ok', 'seq', v_seq, 'entityVersion', v_version, 'merged', v_merged);
end $$;

-- ---------- join with an invite code ----------

create or replace function public.redeem_invite(p_code text, p_display_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv    entities%rowtype;
  v_member entities%rowtype;
  v_mid    uuid;
  v_data   jsonb;
  v_ver    integer;
  v_now    timestamptz := now();
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into v_inv from entities where type = 'invite' and data ->> 'code' = upper(p_code) and deleted_at is null for update;
  if not found then raise exception 'That invite code was not found.'; end if;
  if v_inv.data ->> 'revokedAt' is not null then raise exception 'That invite has been revoked.'; end if;
  if (v_inv.data ->> 'expiresAt')::timestamptz < v_now then raise exception 'That invite has expired.'; end if;

  select * into v_member from entities where type = 'member' and house_id = v_inv.house_id and data ->> 'userId' = auth.uid()::text;
  if found then
    v_mid := v_member.id;
    v_ver := v_member.version + 1;
    v_data := v_member.data || jsonb_build_object('status', 'active', 'displayName', p_display_name, 'version', v_ver, 'updatedAt', to_jsonb(v_now), 'deletedAt', null);
    if v_member.data ->> 'role' <> 'owner' then v_data := v_data || jsonb_build_object('role', v_inv.data ->> 'role'); end if;
    update entities set data = v_data, version = v_ver, deleted_at = null, updated_at = v_now where type = 'member' and id = v_mid;
  else
    v_mid := gen_random_uuid();
    v_ver := 1;
    v_data := jsonb_build_object(
      'id', v_mid, 'houseId', v_inv.house_id, 'type', 'member', 'version', 1, 'schemaVersion', 1,
      'createdAt', to_jsonb(v_now), 'updatedAt', to_jsonb(v_now), 'updatedBy', auth.uid(), 'deletedAt', null,
      'userId', auth.uid(), 'displayName', p_display_name, 'role', v_inv.data ->> 'role', 'status', 'active');
    insert into entities (type, id, house_id, version, data) values ('member', v_mid, v_inv.house_id, 1, v_data);
  end if;
  insert into house_members (house_id, user_id, role, status)
  values (v_inv.house_id, auth.uid(), v_data ->> 'role', 'active')
  on conflict (house_id, user_id) do update set status = 'active', role = excluded.role where house_members.role <> 'owner';

  update entities set version = version + 1,
         data = data || jsonb_build_object('uses', coalesce((data ->> 'uses')::integer, 0) + 1, 'version', version + 1)
   where type = 'invite' and id = v_inv.id;

  -- Broadcast both changes so devices already in the house see the new member.
  insert into events (id, house_id, entity_type, entity_id, op, patch, base_version, entity_version, actor_id, client_id)
  values (gen_random_uuid(), v_inv.house_id, 'member', v_mid, 'upsert', v_data, v_ver - 1, v_ver, auth.uid(), 'invite'),
         (gen_random_uuid(), v_inv.house_id, 'invite', v_inv.id, 'upsert',
          jsonb_build_object('uses', coalesce((v_inv.data ->> 'uses')::integer, 0) + 1), v_inv.version, v_inv.version + 1, auth.uid(), 'invite');
  return v_inv.house_id;
end $$;

grant execute on function public.create_house(jsonb, jsonb), public.push_event(jsonb), public.redeem_invite(text, text) to authenticated;
revoke execute on function public.create_house(jsonb, jsonb), public.push_event(jsonb), public.redeem_invite(text, text) from anon;

-- ---------- realtime: broadcast every persisted event ----------
do $$ begin
  alter publication supabase_realtime add table public.events;
exception when duplicate_object then null; end $$;

-- ---------- storage: private bucket for scan video, readable/writable by house members ----------
-- Object path: <house_id>/<session_id>/<media_id>/<chunk>
insert into storage.buckets (id, name, public) values ('scans', 'scans', false) on conflict (id) do nothing;

drop policy if exists scans_read on storage.objects;
create policy scans_read on storage.objects for select to authenticated
  using (bucket_id = 'scans' and public.is_member(((storage.foldername(name))[1])::uuid));

drop policy if exists scans_write on storage.objects;
create policy scans_write on storage.objects for insert to authenticated
  with check (bucket_id = 'scans' and public.is_member(((storage.foldername(name))[1])::uuid));

drop policy if exists scans_update on storage.objects;
create policy scans_update on storage.objects for update to authenticated
  using (bucket_id = 'scans' and public.is_member(((storage.foldername(name))[1])::uuid));

drop policy if exists scans_delete on storage.objects;
create policy scans_delete on storage.objects for delete to authenticated
  using (bucket_id = 'scans' and public.member_role(((storage.foldername(name))[1])::uuid) in ('owner', 'admin'));
