\set ON_ERROR_STOP on

insert into auth.users(id) values
 ('00000000-0000-0000-0000-000000000201'),
 ('00000000-0000-0000-0000-000000000202'),
 ('00000000-0000-0000-0000-000000000203'),
 ('00000000-0000-0000-0000-000000000204'),
 ('00000000-0000-0000-0000-000000000205'),
 ('00000000-0000-0000-0000-000000000206');
insert into public.content_modules(slug,body,version) values ('content-canary','{}','1');

create function pg_temp.act_as(u text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(u, ''), false);
  execute 'set role authenticated';
end $$;
create function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAIL: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;
create function pg_temp.expect_error(statement text, expected text, msg text)
returns void language plpgsql as $$
declare err text;
begin
  begin execute statement;
  exception when others then
    get stacked diagnostics err = message_text;
    if position(expected in err) = 0 then raise exception 'FAIL: %: unexpected error: %', msg, err; end if;
    raise notice 'ok - %', msg; return;
  end;
  raise exception 'FAIL: %: statement unexpectedly succeeded', msg;
end $$;

select pg_temp.check(not has_function_privilege('anon','public.share_completed_count(integer,uuid)','execute'), 'anon cannot share counts');
select pg_temp.check(not has_function_privilege('anon','public.couple_completed_counts()','execute'), 'anon cannot read counts');
select pg_temp.check(not has_function_privilege('authenticated','public.prepare_account_deletion(uuid)','execute'), 'clients cannot prepare arbitrary deletions');
select pg_temp.check(has_function_privilege('service_role','public.prepare_account_deletion(uuid)','execute'), 'server can prepare deletion');
select pg_temp.check(not has_table_privilege('authenticated','public.account_deletion_tombstones','select'), 'tombstones inaccessible to clients');
select pg_temp.check(not has_function_privilege('authenticated','public.repair_accept_pair_invite_impl(text)','execute'), 'unguarded original pairing implementation is inaccessible');
select pg_temp.check(not has_function_privilege('authenticated','public.repair_unlink_couple_impl()','execute'), 'unguarded original unlink implementation is inaccessible');
select pg_temp.check(not has_function_privilege('authenticated','public.lock_expected_couple(uuid)','execute'), 'lock helper is not a client RPC');
select pg_temp.check(to_regprocedure('public.unlink_couple()') is null, 'no unguarded no-argument unlink exists');
select pg_temp.check(to_regprocedure('public.share_completed_count(integer)') is null, 'no unguarded one-argument share exists');
select pg_temp.check(to_regprocedure('public.withdraw_completed_count()') is null, 'no unguarded no-argument withdrawal exists');
select pg_temp.check(not has_function_privilege('anon','public.unlink_couple(uuid)','execute'), 'anon cannot unlink');
select pg_temp.check(not has_function_privilege('anon','public.withdraw_completed_count(uuid)','execute'), 'anon cannot withdraw');
select pg_temp.check(not has_table_privilege('authenticated','public.couple_completed_count_shares','select'), 'count table inaccessible directly');
select pg_temp.check(not has_table_privilege('authenticated','public.couple_completed_count_shares','insert'), 'count table cannot be forged directly');
select pg_temp.check((select pg_get_function_result('public.couple_completed_counts()'::regprocedure)) = 'TABLE(owner_id uuid, completed_count integer)', 'RPC exposes exactly owner_id and integer count');

select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select pg_temp.expect_error($q$select public.share_completed_count(0,'00000000-0000-0000-0000-000000000999')$q$, 'pairing changed', 'cannot share while unpaired');
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'no aggregate consent by default');
select public.create_pair_invite() as revoked_code \gset
select public.revoke_pair_invite();
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000202');
select pg_temp.expect_error(format('select public.accept_pair_invite(%L)', :'revoked_code'), 'invalid or expired', 'user can revoke invite explicitly');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select public.create_pair_invite() as first_code \gset
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000202');
select public.accept_pair_invite(:'first_code') as first_couple \gset
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'pairing does not imply consent');
reset role;

-- Sensitive canaries must not be consulted or appear in the count RPC.
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
insert into activity_progress(item_id,status,data) values ('TITLE_CANARY','completed','{"answer":"PRIVATE_ANSWER_CANARY"}');
insert into activity_progress(item_id,status,data,visibility) values ('FULL_TITLE_CANARY','completed','{"answer":"FULL_ANSWER_CANARY"}','shared_full');
insert into assessment_responses(assessment_id,answers,scores,shared_scores) values ('ASSESSMENT_CANARY','{"answer":"ANSWER_CANARY"}','{"score":"SCORE_CANARY"}','{"leak":"SUMMARY_CANARY"}');
insert into journal_entries(prompt,ciphertext) values ('JOURNAL_PROMPT_CANARY','JOURNAL_CANARY');
insert into journal_entries(prompt,ciphertext,visibility) values ('FULL_JOURNAL_PROMPT_CANARY','FULL_JOURNAL_CANARY','shared_full');
insert into checkins(kind,answers,visibility) values ('daily','{"secret":"FULL_CHECKIN_CANARY"}','shared_full');
insert into safety_screens(positive) values (true);
select pg_temp.check((select count(*)=2 from public.activity_progress) and (select count(*)=2 from public.journal_entries) and (select count(*)=1 from public.checkins), 'owner retains access to private and full-labelled rows');
select pg_temp.expect_error('select public.share_completed_count(null, public.my_couple_id())', 'count must be', 'null count rejected');
select pg_temp.expect_error('select public.share_completed_count(-1, public.my_couple_id())', 'count must be', 'negative count rejected');
select pg_temp.expect_error('select public.share_completed_count(100001, public.my_couple_id())', 'count must be', 'oversized count rejected');
select pg_temp.expect_error('select public.share_completed_count(0, null)', 'expected couple required', 'null expected ID cannot share');
select pg_temp.expect_error('select public.withdraw_completed_count(null)', 'expected couple required', 'null expected ID cannot withdraw');
select pg_temp.expect_error('select public.unlink_couple(null)', 'expected couple required', 'null expected ID cannot unlink');
select pg_temp.expect_error('select public.share_completed_count(0)', 'does not exist', 'missing expected ID cannot share');
select pg_temp.expect_error('select public.withdraw_completed_count()', 'does not exist', 'missing expected ID cannot withdraw');
select pg_temp.expect_error('select public.unlink_couple()', 'does not exist', 'missing expected ID cannot unlink');
select public.share_completed_count(0, public.my_couple_id());
select pg_temp.check((select count(*)=1 and min(completed_count)=0 from public.couple_completed_counts()), 'zero is explicit consent, not absence');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000202');
select pg_temp.check((select count(*)=1 and min(completed_count)=0 and min(owner_id::text)='00000000-0000-0000-0000-000000000201' from public.couple_completed_counts()), 'partner sees only opted-in zero');
select pg_temp.check((select jsonb_agg(to_jsonb(c))::text !~ 'CANARY|title|timestamp|assessment|safety|journal|answer' from public.couple_completed_counts() c), 'aggregate cannot expose private canaries or extra fields');
select pg_temp.check(not exists(select 1 from public.activity_progress), 'aggregate consent does not expose private or full-labelled progress');
select pg_temp.check(not exists(select 1 from public.journal_entries), 'aggregate consent does not expose private or full-labelled journals');
select pg_temp.check(not exists(select 1 from public.checkins), 'aggregate consent does not expose full-labelled check-ins');
select pg_temp.check(not exists(select 1 from public.assessment_responses), 'aggregate consent does not expose assessments');
select pg_temp.check(not exists(select 1 from public.safety_screens), 'aggregate consent does not expose safety screens');
select pg_temp.expect_error($q$insert into public.couple_completed_count_shares(couple_id,owner_id,completed_count) values (public.my_couple_id(),auth.uid(),123)$q$, 'permission denied', 'cannot forge direct share');
select public.share_completed_count(100000, public.my_couple_id());
select pg_temp.check((select count(*)=2 from public.couple_completed_counts()), 'both users may opt in independently');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select public.withdraw_completed_count(public.my_couple_id());
select pg_temp.check((select count(*)=1 and min(owner_id::text)='00000000-0000-0000-0000-000000000202' from public.couple_completed_counts()), 'withdrawal removes only own share');
select public.share_completed_count(7, public.my_couple_id());
select public.unlink_couple(public.my_couple_id());
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'unlink immediately hides old counts');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000202');
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'former partner loses access');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select public.create_pair_invite() as second_code \gset
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000203');
select public.accept_pair_invite(:'second_code') as second_couple \gset
select pg_temp.check(:'first_couple' <> :'second_couple', 're-pair creates a distinct couple');
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'new partner cannot see old consent');
select pg_temp.check(not exists(select 1 from public.activity_progress) and not exists(select 1 from public.journal_entries) and not exists(select 1 from public.checkins), 'new partner cannot see old full-labelled rows');
select public.share_completed_count(12, public.my_couple_id());
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select pg_temp.check((select count(*)=1 and min(completed_count)=12 from public.couple_completed_counts()), 'new partner must opt in independently');
select public.share_completed_count(4, public.my_couple_id());
-- Model a write delayed across re-pair: legacy trigger binds it to the new
-- couple, but full-row sharing remains disabled even after count consent.
insert into public.activity_progress(item_id,status,data,visibility) values ('DELAYED_TITLE','completed','{"secret":"DELAYED_PROGRESS"}','shared_full');
insert into public.journal_entries(prompt,ciphertext,visibility) values ('DELAYED_PROMPT','DELAYED_JOURNAL','shared_full');
insert into public.checkins(kind,answers,visibility) values ('daily','{"secret":"DELAYED_CHECKIN"}','shared_full');
select pg_temp.check((select shared_with_couple_id = :'second_couple'::uuid from public.activity_progress where item_id='DELAYED_TITLE') and (select shared_with_couple_id = :'second_couple'::uuid from public.journal_entries where ciphertext='DELAYED_JOURNAL') and (select shared_with_couple_id = :'second_couple'::uuid from public.checkins where answers->>'secret'='DELAYED_CHECKIN'), 'delayed full-labelled inserts can bind to current couple but remain owner-only');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000203');
select pg_temp.check((select count(*)=2 and sum(completed_count)=16 from public.couple_completed_counts()), 'new pair sees only explicitly consented counts');
select pg_temp.check(not exists(select 1 from public.activity_progress) and not exists(select 1 from public.journal_entries) and not exists(select 1 from public.checkins), 'count consent cannot expose delayed full-labelled rows');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
-- An old confirmation must not affect the new pairing, including either share.
select pg_temp.expect_error(format('select public.share_completed_count(444, %L)', :'first_couple'), 'pairing changed', 'stale share is rejected');
select pg_temp.expect_error(format('select public.withdraw_completed_count(%L)', :'first_couple'), 'pairing changed', 'stale withdrawal is rejected');
select pg_temp.expect_error(format('select public.unlink_couple(%L)', :'first_couple'), 'pairing changed', 'stale unlink is rejected');
select pg_temp.check(public.my_couple_id() = :'second_couple'::uuid, 'stale unlink preserves current pairing');
select pg_temp.check((select count(*)=2 and sum(completed_count)=16 from public.couple_completed_counts()), 'stale mutations preserve both current shares');
select public.withdraw_completed_count(:'second_couple');
select pg_temp.check((select count(*)=1 and min(completed_count)=12 from public.couple_completed_counts()), 'valid withdrawal removes only current own share');
select public.share_completed_count(4, :'second_couple');
insert into public.conversation_sessions(couple_id,guide_id) values (public.my_couple_id(),'CURRENT_CANARY');
reset role;
select pg_temp.check((select completed_count=7 from public.couple_completed_count_shares where couple_id=:'first_couple' and owner_id='00000000-0000-0000-0000-000000000201'), 'current withdrawal does not delete historical couple share');
-- Historical conversation + accepted_by FK reference, both must be handled.
insert into public.conversation_sessions(couple_id,guide_id,started_by) values (:'first_couple','OLD_CANARY','00000000-0000-0000-0000-000000000201');
insert into public.pair_invites(code,inviter_id,accepted_by,accepted_at,revoked_at) values ('historical','00000000-0000-0000-0000-000000000204','00000000-0000-0000-0000-000000000201',clock_timestamp(),clock_timestamp());

-- Preparation may commit while Auth deletion fails. The account remains blocked,
-- the survivor is already unlinked, and a retry is safe.
set role service_role;
select public.prepare_account_deletion('00000000-0000-0000-0000-000000000201');
select public.prepare_account_deletion('00000000-0000-0000-0000-000000000201');
reset role;
select pg_temp.check(not exists(select 1 from public.active_couple_members where user_id in ('00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000203')), 'preparation frees both partners');
select pg_temp.check((select status='unlinked' from public.couples where id=:'second_couple'), 'preparation unlinks active couple');
select pg_temp.check(not exists(select 1 from public.conversation_sessions where started_by='00000000-0000-0000-0000-000000000201'), 'current and historical conversation creator references removed');
select pg_temp.check(not exists(select 1 from public.pair_invites where accepted_by='00000000-0000-0000-0000-000000000201' or inviter_id='00000000-0000-0000-0000-000000000201'), 'historical invite references removed');
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select pg_temp.check(not exists(select 1 from public.profiles), 'pending user denied own profile via restrictive RLS');
select pg_temp.check(not exists(select 1 from public.activity_progress), 'pending user denied own private data');
select pg_temp.expect_error('select public.create_pair_invite()', 'account unavailable', 'pending account cannot invite');
select pg_temp.expect_error($q$select public.accept_pair_invite(repeat('F', 64))$q$, 'account unavailable', 'pending account cannot inspect invitation');
select pg_temp.expect_error(format('select public.unlink_couple(%L)', :'second_couple'), 'account unavailable', 'pending account cannot call unlink');
select pg_temp.expect_error('select public.couple_completed_counts()', 'account unavailable', 'pending account cannot read aggregates');
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000203');
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'survivor cannot read old counts');
select public.create_pair_invite() as survivor_code \gset
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000205');
select public.accept_pair_invite(:'survivor_code');
select pg_temp.check(not exists(select 1 from public.couple_completed_counts()), 'survivor can re-pair without old consent');
reset role;
create table public.test_blocking_fk (user_id uuid references auth.users(id));
insert into public.test_blocking_fk values ('00000000-0000-0000-0000-000000000201');
select pg_temp.expect_error($q$delete from auth.users where id='00000000-0000-0000-0000-000000000201'$q$, 'foreign key constraint', 'unexpected auth FK fails safely');
select pg_temp.check(exists(select 1 from public.account_deletion_tombstones where user_id='00000000-0000-0000-0000-000000000201'), 'failed Auth deletion retains denial marker');
drop table public.test_blocking_fk;
delete from auth.users where id='00000000-0000-0000-0000-000000000201';
select pg_temp.check(not exists(select 1 from auth.users where id='00000000-0000-0000-0000-000000000201'), 'auth user actually deleted on retry');
select pg_temp.act_as('00000000-0000-0000-0000-000000000201');
select pg_temp.check(not exists(select 1 from public.content_modules), 'ghost JWT denied even content policy');
select pg_temp.check(not exists(select 1 from public.profiles), 'ghost JWT denied profiles');
select pg_temp.expect_error(format('select public.share_completed_count(1,%L)', :'second_couple'), 'account unavailable', 'ghost JWT denied RPC');
reset role;

-- Direct Auth admin deletion without a preparatory RPC is also safe.
select pg_temp.act_as('00000000-0000-0000-0000-000000000204');
select public.create_pair_invite() as direct_code \gset
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-000000000206');
select public.accept_pair_invite(:'direct_code');
insert into public.conversation_sessions(couple_id,guide_id) values (public.my_couple_id(),'DIRECT_DELETE');
reset role;
delete from auth.users where id='00000000-0000-0000-0000-000000000206';
select pg_temp.check(not exists(select 1 from public.active_couple_members where user_id='00000000-0000-0000-0000-000000000204'), 'direct delete trigger frees survivor');
select pg_temp.check(exists(select 1 from public.account_deletion_tombstones where user_id='00000000-0000-0000-0000-000000000206'), 'direct delete trigger leaves JWT denial marker');
\echo 'Account deletion and count consent SQL tests passed.'
