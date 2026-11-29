-- Run between the hardening and count-consent migrations in the isolated suite.
-- These are real shares which the old policy would expose to the current pair.
\set ON_ERROR_STOP on
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000011', false);
set role authenticated;
insert into public.activity_progress(item_id, status, data, visibility)
  values ('pre_upgrade_bound', 'completed', '{"secret":"PRE_UPGRADE_PROGRESS"}', 'shared_full');
insert into public.checkins(kind, answers, visibility)
  values ('daily', '{"secret":"PRE_UPGRADE_CHECKIN"}', 'shared_full');
insert into public.journal_entries(prompt, ciphertext, visibility)
  values ('pre_upgrade_bound', 'PRE_UPGRADE_JOURNAL', 'shared_full');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000012', false);
do $$
begin
  if (select count(*) from public.activity_progress where item_id = 'pre_upgrade_bound'
      and shared_with_couple_id = '10000000-0000-0000-0000-000000000011') <> 1
     or (select count(*) from public.checkins where answers->>'secret' = 'PRE_UPGRADE_CHECKIN'
      and shared_with_couple_id = '10000000-0000-0000-0000-000000000011') <> 1
     or (select count(*) from public.journal_entries where ciphertext = 'PRE_UPGRADE_JOURNAL'
      and shared_with_couple_id = '10000000-0000-0000-0000-000000000011') <> 1 then
    raise exception 'pre-upgrade fixture must be bound to and readable by the current partner';
  end if;
end $$;
reset role;
