<p align="center">
  <img src="docs/assets/repair-readme-banner.jpg" alt="Repair: two paths moving alongside each other" width="100%" />
</p>

<h1 align="center">Repair <sub>working title</sub></h1>

<p align="center"><strong>A little more room to listen, reflect, and choose what comes next.</strong></p>

<p align="center">
  <img alt="Project status: internal prototype" src="https://img.shields.io/badge/status-internal%20prototype-D97869?style=flat-square" />
  <img alt="Content status: in review" src="https://img.shields.io/badge/content-in%20review-5D8F8B?style=flat-square" />
  <img alt="Expo SDK 58" src="https://img.shields.io/badge/Expo-SDK%2058-182335?style=flat-square&logo=expo" />
  <img alt="TypeScript" src="https://img.shields.io/badge/built%20with-TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" />
</p>

<p align="center">
  <a href="#what-is-repair">The idea</a> &nbsp;·&nbsp;
  <a href="#explore-the-content">Explore the content</a> &nbsp;·&nbsp;
  <a href="#run-it-locally">Run locally</a> &nbsp;·&nbsp;
  <a href="#privacy--safety">Privacy &amp; safety</a> &nbsp;·&nbsp;
  <a href="docs/content-review.md">Review guide</a>
</p>

> [!CAUTION]
> **Internal development only.** Repair is not therapy, an emergency service, a validated assessment, or a way to determine whether a relationship is safe. All authored content and the safety screen need independent clinical and domestic-violence-specialist review. Do not use real sensitive information or publicly release this prototype. See [release readiness](docs/release-readiness.md).

## What is Repair?

Relationships are rarely one problem with one answer. Repair is an early educational app for people who want a little structure around difficult conversations, individual reflection, and practical next steps—without assuming that staying together is always the right outcome.

The experience is organized around a simple arc: **notice → understand → practice → reflect**. Someone can explore on their own. A partner connection is optional, and participation can be declined or stopped. If fear, coercion, abuse, or violence is present, joint exercises should not be assumed safe; individual specialist support may be more appropriate.

## Explore the content

The library contains **18 draft modules and 244 authored activities**, including original assessments, bite-size lessons, guided exercises, conversation prompts, journals, and optional rituals. The material is authored and structurally validated, but every module is marked `in_review`—not clinically approved.

| Find your starting point | Topics |
| --- | --- |
| **Stabilize** | Calming conflict · communication · managing disagreements |
| **Repair** | Trust · infidelity · forgiveness and resentment |
| **Reconnect** | Emotional connection · physical intimacy · friendship and fun · shared meaning |
| **Navigate change** | Money · parenting and household load · family boundaries · decisions about the relationship |
| **Meet life's harder seasons** | Major transitions · addiction and recovery · mental health · rebuilding after separation |

**Want to review the writing?** Start with the [content review guide](docs/content-review.md). It links directly to every module and the global safety, onboarding, check-in, and resource files. The editable source lives in [`content/`](content/); the app's generated bundle is built from that source. The [content map](docs/content-map.md) preserves the original product outline, including ideas that are not necessarily implemented.

## What is here today

| Area | Current prototype |
| --- | --- |
| **Guided library** | Text-based activities and local check-ins; relationship content is available only in development builds and internal test builds (the `preview` profile in `apps/mobile/eas.json`). |
| **Personal progress** | A device-local view of activity and reflection counts, with a recent-activity view. Counts are not evidence of improvement, outcomes, or safety. |
| **Accounts** | Optional Supabase email/password account flows when a project is configured. Auth sessions use secure storage on native devices. Activity snapshots are encrypted on native devices (not on web). |
| **Partner connection** | Invite-code pairing and unlinking with an explicitly chosen, narrowly scoped completion-count share. No automatic sharing of journal entries, private answers, or safety information. Backend deployment and real-device verification are still required. |
| **Support** | Safety resources remain available even when saved data cannot be read. The draft screening and safety mode require specialist review. |

This is not a finished or secure two-person service. Account deletion is **disabled by default**, and there is no automatic private-content sync, two-device conversation sync, or verified partner comparison. The optional app lock and native snapshot encryption have not had an independent security review. A store (`production`) build intentionally does not expose the unreviewed relationship library; internal `preview` builds do, with a banner, for the owner and chosen testers only. See [the release checklist](docs/release-readiness.md) and [database notes](supabase/README.md) for the full limitations.

## Privacy & safety

- **Encryption has limits.** On iOS and Android, each activity snapshot is encrypted with XChaCha20-Poly1305 under a device key kept in the platform keystore, and an older plaintext snapshot is rewritten encrypted on first read. This protects copied app files and backups without the key. It does not protect data while the app is open or from anyone who can unlock the phone. The web preview stores snapshots unencrypted.
- **App lock is optional.** Turn it on from Me > Privacy. It asks for the phone's own biometrics or PIN whenever the app opens or returns from the background, and covers content in the app switcher. Anyone who knows the phone's PIN can still open it, and crisis lines stay visible on the lock screen. Many draft content notices still say storage is unencrypted and has no lock; that conservative wording awaits the content review.
- **Separate snapshots, not automatic migration.** Signed-in accounts use separate local snapshots. Earlier data remains in a shared signed-out guest snapshot; signing in does not import or upload it. Anyone using guest mode on the same device can access that guest data.
- **Sharing is voluntary and limited.** The prototype sends a completion count only after an explicit sharing action. A missing partner count means it is unavailable or not shared—not that someone has done nothing. Unlinking stops server-side access, but cannot recall copies already downloaded.
- **Deletion has boundaries.** Safety & Support can delete the current local snapshot after confirmation. When signed out, that means the shared guest snapshot, which may include earlier data; other account snapshots are separate. Device traces, backups, and outside copies may remain. Server account deletion is not enabled or verified.
- **Safety comes before engagement.** The app cannot verify consent, prevent monitoring, guarantee a discreet exit, or establish that a situation is safe. Support is available without completing a check.

## Run it locally

**Prerequisites:** Node.js 22.13 or newer, pnpm 10.28.0, and a compatible Expo development client or simulator. Use test information only.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm content:build
pnpm test
pnpm typecheck
pnpm --filter mobile lint
pnpm mobile
```

Without a configured Supabase project, the app can run in local guest mode. Account and partner features require a separately configured project with all migrations and a reviewed Auth setup. Use only the project's **public** URL and publishable key in client configuration; never put a service-role or secret key in an Expo bundle or commit. See [Supabase setup and limitations](supabase/README.md).

To configure a development build, copy [`apps/mobile/.env.example`](apps/mobile/.env.example) to `apps/mobile/.env.local` and fill in `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. The local file is ignored by Git. Email confirmation and password-recovery codes require suitable Supabase email templates; this app does not handle email-link callbacks. On the web, Auth sessions are memory-only and end on reload.

A web export can be checked with `pnpm --filter mobile exec expo export --platform web`. It does not replace testing on real iOS and Android devices.

### Database regression tests

With PostgreSQL 16 server binaries installed, run these as a non-root user:

```bash
bash supabase/tests/run.sh
bash supabase/tests/run_account_count.sh
```

Both scripts create isolated temporary PostgreSQL clusters and ignore existing database connection settings. They do not test a live Supabase project. CI also checks content, unit tests, types, mobile lint, the web bundle, and database regressions.

## Under the hood

```text
apps/mobile/               Expo + React Native app and local state
content/                   Human-reviewable YAML: modules and global content
packages/content-schema/   Shared schemas and content types
packages/scoring/          Assessment logic and regression tests
scripts/build-content.ts   Validates and compiles the content bundle
supabase/                  Proposed migrations, RLS tests and server functions
docs/                      Review guide, product map and release checklist
```

Content is versioned like code: edit the YAML, run `pnpm content:build`, and include the updated generated bundle. `pnpm content:check` verifies that the committed bundle matches the sources. Structural checks do not substitute for specialist review.

---

<p align="center"><strong>Built for thoughtful choices, not prescribed outcomes.</strong></p>
