# Supabase: privacy, pairing, and account lifecycle

This directory contains the proposed backend for the internal Repair prototype. **No hosted project or deployment is established by these files.** The original migration is retained for upgrade compatibility, but its policies are **not safe on their own**. Apply every later hardening migration before exposing any client access, and independently review the deployed configuration before use.

## Pairing and sharing

- Safety settings and safety screens are owner-only. Assessments, progress, journals, and check-ins default to private. The client does not automatically upload local journals, answers, or safety data.
- Pairing is voluntary. Invite codes are long random secrets, expire after seven days, and can be used once. Replacing or explicitly revoking an invitation invalidates it; pairing and unlinking revoke relevant outstanding invitations. These measures do not replace rate limiting, secure delivery, abuse monitoring, or an informed-consent experience.
- `share_completed_count(p_count, p_expected_couple_id)` explicitly shares an **unverified, user-supplied count** with one current partner. It does not upload activity names, journal text, answers, assessments, or safety records. `withdraw_completed_count(p_expected_couple_id)` withdraws the share, and `couple_completed_counts()` returns only the consenting owners and counts for the current active couple. The share, withdrawal, and `unlink_couple(p_expected_couple_id)` functions atomically verify the reviewed couple ID under pairing locks so stale confirmations cannot affect a new pairing. No row means not shared or unavailable—not zero activity. Shares never follow someone into a new couple; unlinking ends server-side access but cannot recall previously downloaded data.
- Other `shared_summary` functionality remains deliberately disabled. Partners cannot read assessment rows or assessment summaries, and owner-supplied score JSON is not exposed through the compatibility view. Do not present arbitrary summaries or comparisons as implemented.
- Full-row partner access to progress, check-ins, and journals is disabled by the latest migration. Legacy `shared_full` values and bindings remain in stored rows but are inert for client partner reads; they are not evidence of current consent. The earlier migrations alone allowed full-row access and must never be exposed without the latest restriction. Service-role, table-owner, and other RLS-bypassing access require separate review.
- Pairing mutations serialize participant changes and prevent multiple active couples. Only trusted code may mutate couple, membership, invitation, or internal pairing tables; bypassing the RPCs can invalidate their invariants. The service role bypasses RLS and must never be included in a client.

## Account deletion is disabled

The repository includes a server-only cleanup RPC and an Edge Function draft. **The endpoint is disabled by default and is not a working deployed account-deletion service.** Its cleanup unlinks the surviving partner and creates a denial marker before requesting Auth deletion, but these are separate transactions. A failure may leave an account blocked and require an operator retry. Previously downloaded data, local snapshots, external services, and backups are not recalled.

Supabase Auth access tokens may remain valid until expiry after user deletion. The migration applies restrictive policies and guards its pairing and count RPCs for deleted or deletion-pending users on fresh database snapshots; this does not prove that every other deployed access path, storage object, in-flight transaction, custom function, or integration is protected. Do not enable the function before completing the [deletion prerequisites and recovery plan](functions/delete-account/README.md), hosted integration tests, and independent security review.

## Upgrade and launch cautions

Stop client access while applying migrations. The earlier hardening migration invalidates old outstanding invite codes; the latest migration disables partner access to full rows regardless of legacy visibility values. If legacy data contains a user in multiple active couples or an active couple with more than two members, the migration fails and rolls back instead of choosing a partner. Keep clients blocked until data is safely reconciled and all migrations succeed.

The schema does not prove that journal `ciphertext` is encrypted on device or implement key management. RLS tests and migration files alone do not establish the safety of hosted Auth, API grants, Realtime, backups, secrets, or operational processes. Do not seed real user data or use this prototype for real sensitive information.

## Isolated regression tests

Install PostgreSQL 16 server binaries and Node.js, then run as a non-root user:

```bash
bash supabase/tests/run.sh
bash supabase/tests/run_account_count.sh
```

Both scripts initialize disposable socket-only clusters, ignore external database connection settings, and clean up on exit. Together they exercise legacy upgrades, RLS and privilege boundaries, pairing races, consent and withdrawal, unlink/re-pair isolation, deletion cleanup, stale JWTs, and mock Edge Function behavior. The Auth schema is a local stub: these are **not** hosted Supabase, native-device, or clinical tests.
