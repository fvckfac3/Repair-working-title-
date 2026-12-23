# Repair mobile prototype

Expo SDK 58 and Expo Router power this local-first development prototype. See the [root README](../../README.md) for setup and the [release-readiness checklist](../../docs/release-readiness.md) for required clinical, safety, privacy and security work.

- `src/app/(tabs)`: Today, Library, Us and Me.
- `src/app/module/[slug].tsx`: module overview and entry checks.
- `src/app/activity/[id].tsx`: routes to the activity players in `src/features/players`.
- `src/app/safety.tsx`: support information and resource links.
- `src/app/auth/` and `src/auth/`: optional account and session flows.
- `src/app/couple/` and `src/features/couple/`: voluntary linking and explicit count sharing.
- `src/content/`: generated content bundle and lookup helpers. Edit YAML, not the generated JSON.
- `src/state/`: local device state and persistence; `encrypted-storage.ts` seals snapshots on native builds.
- `src/lock/`: the optional app lock and its lock screen.

The development preview uses unreviewed draft content. It must not be publicly released or used for sensitive data. Account-scoped local snapshots reduce accidental mixing. On native builds snapshots are encrypted with a keystore-held device key and an optional app lock is available; neither has had an independent security review, and the web preview is unencrypted. Optional account and pairing flows require a configured Supabase project; only an explicitly shared activity count is sent to a partner. Account deletion is disabled by default. Device access or monitoring can expose local information; navigation away from the app does not erase traces.

Supabase settings for the Repair project are in `.env.development` (dev server) and `.env.production` (release and EAS builds). They hold only the project URL and its publishable key, which is meant to ship in apps; never add a secret or service-role key. `eas.json` defines `development` (dev client APK), `preview` (internal APK) and `production` builds. Only `preview` sets `EXPO_PUBLIC_INTERNAL_DRAFTS=true`, which shows the unreviewed draft content outside development with an "Internal test build" banner; never set it for a store build or in the `.env` files.

```bash
pnpm start       # from this folder; or run `pnpm mobile` at the root
pnpm typecheck
pnpm lint
```
