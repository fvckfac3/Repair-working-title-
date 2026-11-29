-- Count sharing is an explicitly supplied, unverified integer, not a count
-- inferred from private activity.  Consent belongs to exactly one couple.
-- Account tombstones intentionally survive auth.users deletion: Supabase
-- access tokens can remain valid until expiry even after an account is gone.
begin;

create table public.account_deletion_tombstones (
  user_id uuid primary key,
  requested_at timestamptz not null default clock_timestamp()
);
alter table public.account_deletion_tombstones enable row level security;
revoke all on public.account_deletion_tombstones from public, anon, authenticated;

create function public.account_is_live()
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp as $$
  select auth.uid() is not null
    and exists (select 1 from auth.users u where u.id = auth.uid())
    and not exists (select 1 from public.account_deletion_tombstones t where t.user_id = auth.uid())
$$;
revoke all on function public.account_is_live() from public, anon;
grant execute on function public.account_is_live() to authenticated;

-- Restrictive policies AND with existing owner/partner policies. They do not
-- expand any access. A deleted or deletion-pending JWT cannot use old grants.
do $$
declare t text;
begin
  foreach t in array array['profiles','private_settings','couples','couple_members',
    'pair_invites','content_modules','content_items','assessment_responses',
    'activity_progress','journal_entries','checkins','conversation_sessions','safety_screens']
  loop
    execute format('create policy account_live_required on public.%I as restrictive for all to authenticated using (public.account_is_live()) with check (public.account_is_live())', t);
  end loop;
end $$;

-- Full-row partner sharing is not supported. Legacy shared_full values and
-- bindings, including bindings made by delayed writes, are never consent for
-- a partner read. Keep owner DML and stored values intact. Removing the old
-- permissive policies is not enough: a future permissive policy would OR with
-- the owner policy, so also AND an owner-only SELECT guard for every RLS role.
-- Privileged RLS-bypassing roles and owner-rights views/SECURITY DEFINER code
-- are outside this guard; do not expose these tables through such API objects.
drop policy progress_partner_read on public.activity_progress;
drop policy journal_partner_read on public.journal_entries;
drop policy checkins_partner_read on public.checkins;
create policy progress_select_owner_required on public.activity_progress
  as restrictive for select to public using (user_id = auth.uid());
create policy journal_select_owner_required on public.journal_entries
  as restrictive for select to public using (user_id = auth.uid());
create policy checkins_select_owner_required on public.checkins
  as restrictive for select to public using (user_id = auth.uid());

-- All pairing mutations already call this helper while holding the existing
-- per-user advisory locks. Keep its real version-row write: it is essential at
-- REPEATABLE READ. The extra check closes pairing for pending/deleted accounts.
create or replace function public.touch_pairing_user(who uuid)
returns void language plpgsql
set search_path = pg_catalog, public, pg_temp as $$
begin
  if not exists (select 1 from auth.users where id = who)
     or exists (select 1 from public.account_deletion_tombstones where user_id = who) then
    raise exception 'account unavailable';
  end if;
  insert into public.pairing_versions (user_id, version) values (who, 1)
  on conflict (user_id) do update set version = public.pairing_versions.version + 1;
  if not exists (select 1 from auth.users where id = who)
     or exists (select 1 from public.account_deletion_tombstones where user_id = who) then
    raise exception 'account unavailable';
  end if;
end $$;
revoke all on function public.touch_pairing_user(uuid) from public, anon, authenticated;

create or replace function public.my_couple_id()
returns uuid language sql stable security definer
set search_path = pg_catalog, public, pg_temp as $$
  select acm.couple_id from public.active_couple_members acm
  join public.couples c on c.id = acm.couple_id
  where public.account_is_live() and acm.user_id = auth.uid() and c.status = 'active'
$$;
create or replace function public.is_partner(other uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp as $$
  select public.account_is_live() and exists (
    select 1 from public.active_couple_members me
    join public.active_couple_members them on them.couple_id = me.couple_id
    join public.couples c on c.id = me.couple_id
    where me.user_id = auth.uid() and them.user_id = other
      and other <> auth.uid() and c.status = 'active'
      and exists (select 1 from auth.users u where u.id = them.user_id)
      and not exists (select 1 from public.account_deletion_tombstones t where t.user_id = them.user_id)
  )
$$;

-- Preserve the existing hardening implementation verbatim behind guarded RPC
-- wrappers. Internal implementations are not callable by client roles.
alter function public.create_pair_invite() rename to repair_create_pair_invite_impl;
alter function public.accept_pair_invite(text) rename to repair_accept_pair_invite_impl;
alter function public.unlink_couple() rename to repair_unlink_couple_impl;
revoke all on function public.repair_create_pair_invite_impl(),
  public.repair_accept_pair_invite_impl(text), public.repair_unlink_couple_impl()
  from public, anon, authenticated;

create function public.create_pair_invite()
returns text language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
begin
  if not public.account_is_live() then raise exception 'account unavailable'; end if;
  return public.repair_create_pair_invite_impl();
end $$;
create function public.accept_pair_invite(invite_code text)
returns uuid language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
begin
  if not public.account_is_live() then raise exception 'account unavailable'; end if;
  return public.repair_accept_pair_invite_impl(invite_code);
end $$;
revoke all on function public.create_pair_invite(), public.accept_pair_invite(text) from public, anon;
grant execute on function public.create_pair_invite(), public.accept_pair_invite(text) to authenticated;

create function public.revoke_pair_invite()
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
declare caller uuid := auth.uid();
begin
  if caller is null then raise exception 'not authenticated'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('repair.pair:' || caller::text, 0));
  perform public.touch_pairing_user(caller);
  update public.pair_invites set expires_at = least(expires_at, clock_timestamp()), revoked_at = clock_timestamp()
    where inviter_id = caller and accepted_at is null and revoked_at is null;
end $$;
revoke all on function public.revoke_pair_invite() from public, anon;
grant execute on function public.revoke_pair_invite() to authenticated;

create table public.couple_completed_count_shares (
  couple_id uuid not null,
  owner_id uuid not null,
  completed_count integer not null check (completed_count between 0 and 100000),
  primary key (couple_id, owner_id),
  foreign key (couple_id, owner_id) references public.couple_members (couple_id, user_id) on delete cascade
);
alter table public.couple_completed_count_shares enable row level security;
revoke all on public.couple_completed_count_shares from public, anon, authenticated;

-- Match existing lock order and version writes. Any pair transition or count
-- withdrawal must serialize with both readers and writers, including under
-- REPEATABLE READ. A concurrent change causes an error/retry, never rebinding.
create function public.lock_count_scope()
returns uuid language plpgsql
set search_path = pg_catalog, public, pg_temp as $$
declare caller uuid := auth.uid(); current_couple uuid; partner uuid; actual_partner uuid;
begin
  if caller is null then raise exception 'not authenticated'; end if;
  current_couple := public.my_couple_id();
  if current_couple is not null then
    select user_id into partner from public.active_couple_members
      where couple_id = current_couple and user_id <> caller limit 1;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('repair.pair:' || least(caller, coalesce(partner, caller))::text, 0));
  if partner is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('repair.pair:' || greatest(caller, partner)::text, 0));
  end if;
  perform public.touch_pairing_user(least(caller, coalesce(partner, caller)));
  if partner is not null then perform public.touch_pairing_user(greatest(caller, partner)); end if;
  if not public.account_is_live() then raise exception 'account unavailable'; end if;
  if public.my_couple_id() is distinct from current_couple then raise exception 'pairing changed; retry'; end if;
  if current_couple is not null then
    select user_id into actual_partner from public.active_couple_members
      where couple_id = current_couple and user_id <> caller limit 1;
    if actual_partner is distinct from partner then raise exception 'pairing changed; retry'; end if;
  end if;
  return current_couple;
end $$;
revoke all on function public.lock_count_scope() from public, anon, authenticated;

-- Never derive consent from the currently active pair alone. The exact ID
-- reviewed by the caller must still match *after* both pairing locks and the
-- version writes are held; those locks remain held until the RPC commits.
create function public.lock_expected_couple(p_expected_couple_id uuid)
returns uuid language plpgsql
set search_path = pg_catalog, public, pg_temp as $$
declare current_couple uuid;
begin
  if p_expected_couple_id is null then raise exception 'expected couple required'; end if;
  current_couple := public.lock_count_scope();
  if current_couple is distinct from p_expected_couple_id then
    raise exception 'pairing changed; refresh and review again';
  end if;
  return current_couple;
end $$;
revoke all on function public.lock_expected_couple(uuid) from public, anon, authenticated;

-- The original no-argument unlink was renamed above and is private. The
-- wrapper's locks remain held when it invokes the original implementation.
create function public.unlink_couple(p_expected_couple_id uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
begin
  perform public.lock_expected_couple(p_expected_couple_id);
  perform public.repair_unlink_couple_impl();
end $$;
revoke all on function public.unlink_couple(uuid) from public, anon;
grant execute on function public.unlink_couple(uuid) to authenticated;

create function public.share_completed_count(p_count integer, p_expected_couple_id uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
declare current_couple uuid;
begin
  if p_count is null or p_count < 0 or p_count > 100000 then raise exception 'count must be between 0 and 100000'; end if;
  current_couple := public.lock_expected_couple(p_expected_couple_id);
  if current_couple is null or not exists (
    select 1 from public.active_couple_members m where m.couple_id = current_couple and m.user_id <> auth.uid()
  ) then raise exception 'active pair required'; end if;
  insert into public.couple_completed_count_shares (couple_id, owner_id, completed_count)
    values (current_couple, auth.uid(), p_count)
  on conflict (couple_id, owner_id) do update set completed_count = excluded.completed_count;
end $$;

create function public.withdraw_completed_count(p_expected_couple_id uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
declare current_couple uuid;
begin
  current_couple := public.lock_expected_couple(p_expected_couple_id);
  delete from public.couple_completed_count_shares
    where couple_id = current_couple and owner_id = auth.uid();
end $$;

create function public.couple_completed_counts()
returns table (owner_id uuid, completed_count integer)
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
declare current_couple uuid;
begin
  current_couple := public.lock_count_scope();
  return query
    select s.owner_id, s.completed_count
    from public.couple_completed_count_shares s
    join public.active_couple_members m on m.couple_id = s.couple_id and m.user_id = s.owner_id
    where s.couple_id = current_couple;
end $$;
revoke all on function public.share_completed_count(integer, uuid), public.withdraw_completed_count(uuid),
  public.couple_completed_counts() from public, anon;
grant execute on function public.share_completed_count(integer, uuid), public.withdraw_completed_count(uuid),
  public.couple_completed_counts() to authenticated;

-- Server-only, retryable preparation. Invoked before Auth deletion and again
-- from the auth.users trigger, so direct administrative deletion also unlinks.
-- A tombstone and all cleanup commit together. Failure leaves neither half-done.
create function public.prepare_account_deletion(p_user_id uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
declare current_couple uuid; partner uuid; actual_couple uuid; actual_partner uuid;
begin
  if p_user_id is null then raise exception 'user required'; end if;
  if exists (select 1 from public.account_deletion_tombstones where user_id = p_user_id) then return; end if;
  select acm.couple_id into current_couple from public.active_couple_members acm
    join public.couples c on c.id = acm.couple_id
    where acm.user_id = p_user_id and c.status = 'active';
  if current_couple is not null then
    select user_id into partner from public.active_couple_members
      where couple_id = current_couple and user_id <> p_user_id limit 1;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('repair.pair:' || least(p_user_id, coalesce(partner, p_user_id))::text, 0));
  if partner is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('repair.pair:' || greatest(p_user_id, partner)::text, 0));
  end if;
  if exists (select 1 from public.account_deletion_tombstones where user_id = p_user_id) then return; end if;
  if not exists (select 1 from auth.users where id = p_user_id) then
    -- A safe idempotent marker if the user was already removed.
    insert into public.account_deletion_tombstones(user_id) values (p_user_id) on conflict do nothing;
    return;
  end if;
  perform public.touch_pairing_user(least(p_user_id, coalesce(partner, p_user_id)));
  if partner is not null then perform public.touch_pairing_user(greatest(p_user_id, partner)); end if;
  select acm.couple_id into actual_couple from public.active_couple_members acm
    join public.couples c on c.id = acm.couple_id
    where acm.user_id = p_user_id and c.status = 'active';
  if actual_couple is distinct from current_couple then raise exception 'pairing changed; retry deletion'; end if;
  if actual_couple is not null then
    select user_id into actual_partner from public.active_couple_members
      where couple_id = actual_couple and user_id <> p_user_id limit 1;
    if actual_partner is distinct from partner then raise exception 'pairing changed; retry deletion'; end if;
  end if;
  insert into public.account_deletion_tombstones(user_id) values (p_user_id);
  -- Both non-cascading auth.users references must be removed before Auth can
  -- delete the user. This includes conversations in historical couples.
  delete from public.conversation_sessions where started_by = p_user_id;
  delete from public.pair_invites where inviter_id = p_user_id or accepted_by = p_user_id;
  if current_couple is not null then
    update public.pair_invites set expires_at = least(expires_at, clock_timestamp()), revoked_at = clock_timestamp()
      where inviter_id = partner and accepted_at is null and revoked_at is null;
    update public.couples set status = 'unlinked', unlinked_at = clock_timestamp()
      where id = current_couple and status = 'active';
    delete from public.active_couple_members where couple_id = current_couple;
  end if;
  delete from public.couple_completed_count_shares where owner_id = p_user_id;
end $$;
revoke all on function public.prepare_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.prepare_account_deletion(uuid) to service_role;

create function public.cleanup_before_auth_user_delete()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
begin
  perform public.prepare_account_deletion(old.id);
  return old;
end $$;
revoke all on function public.cleanup_before_auth_user_delete() from public, anon, authenticated;
create trigger repair_before_auth_user_delete before delete on auth.users
  for each row execute function public.cleanup_before_auth_user_delete();
commit;
