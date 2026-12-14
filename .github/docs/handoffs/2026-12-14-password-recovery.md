# Handoff: Password Recovery for Invited Players (2026-12-14)

Written for a fresh Claude Code session with no memory of this work. Read this before touching
anything related to password recovery, invitations, local sessions, or `server/utils/authorization.ts`.

## Status at a glance

- **Feature is implemented, reviewed, and verified on disposable infrastructure. It is committed
  locally but NOT pushed, and NOT deployed.**
- Commit: `5e8cffc` — `feat(auth): add password recovery for recovery-eligible local accounts` (this
  machine's `main`, 32 files). Check `git log` for anything after it before assuming this is still the
  tip.
- **If you are starting from a different clone/remote than the one this was committed on, this commit
  may not be there yet.** It was never pushed (no push was authorized this session). Check
  `git log --oneline -5` and `git log origin/main..HEAD` before doing anything — if the commit is
  missing, the work needs to be pushed from the original machine first, not redone.
- `PASSWORD_RECOVERY_ENABLED` and `INVITATIONS_ENABLED` are **both unset** in every environment this
  work touched, and must stay that way until the one remaining rollout gate below is cleared. Do not
  set either to `true` anywhere, including disposable fixtures, without re-reading the rollout gate
  section first.
- No commit beyond `5e8cffc` has been pushed or deployed. Nothing in this pass touched production.

## What this feature is, and why it exists

A "Forgot password?" flow for local (non-OIDC) accounts that proved control of a real inbox by
completing invitation acceptance. Eldra's World Invitations feature has sat behind an
`INVITATIONS_ENABLED` kill switch specifically because invites could not go out for real until
password recovery existed — this pass builds it. "Verified email" is defined as exactly one event:
completing `redeemInvitation`'s fresh-account-creation branch (see
`server/utils/world-invitations.ts` → `markAccountEmailVerified`). A stored email address alone does
not make an account recovery-eligible.

The design went through four rounds of adversarial security review before implementation (each round
found a real gap in the previous draft — a non-session-bound security stamp, a TOCTOU login race, a
credential-pairing gap, and an unsafe "release the fence and retry" failure path). The résumé below is
the decisions that survived; don't re-derive them from scratch or "simplify" them without re-reading
this section — each exists because an earlier, more obvious design was proven unsafe.

### Session custody: a new, separate cookie/collection for eligible accounts

A recovery-eligible account **never** receives the legacy `eldra_session`/`eldra_refresh` Directus
cookies, and never presents a separate Directus credential cookie alongside anything else. Login for
such an account issues exactly one opaque, hashed, per-session cookie — `eldra_local_session` — backed
by a new collection, `eldra_local_sessions`, which holds the **live Directus access/refresh token
pair server-side**. There is nothing else for the browser to hold, so there is nothing to mismatch (an
earlier draft that paired a local session with a separately-presented Directus cookie was rejected for
exactly this reason — two independently-presented cookies can always be recombined by anyone who
captured one of each). See `server/utils/local-sessions.ts`'s own header comment for the full
reasoning; it's deliberately verbose because this is the part most likely to be "fixed" into something
less safe later.

### The login/reset race is closed by a monotonic generation, checked atomically

`eldra_accounts.reset_generation` (int, starts at 0) is bumped by exactly 1 the instant a reset
acquires its fence. A login for a recovery-eligible account captures the account's **current**
generation BEFORE calling Directus's own `/auth/login` — not after, and not re-derived later — then
issues its session via `issueLocalSessionAtomic` (`server/utils/local-sessions.ts`), **one** transaction
that takes a real row lock (`SELECT ... FOR UPDATE`) and only inserts if the generation still matches
under that lock. If a reset's generation bump landed anywhere between the login's capture and this one
statement — even if that reset's own fence was already released by then — the whole login is rejected,
no cookies of any kind are set. This was proven against the **real** `login.post.ts` handler, not just
a simulated database test — see Verification below.

### Durable, crash-safe reset fence with a terminal blocked state

Releasing the fence on any failure and allowing an immediate retry is unsafe: a Directus password PATCH
that Eldra gave up waiting on may still complete on Directus's side later, and a naive retry-then-later-
landing-write ordering could silently overwrite a password the user just successfully set. So: **no
automatic recovery path exists for anything except a clean, fully-committed success.**
`eldra_accounts.active_reset_token_hash` (the fence), `reset_fence_acquired_at` (staleness, 60s), and
`reset_blocked_reason` (terminal — once set, every subsequent reset attempt for that account is refused
outright, not just delayed) implement this. `releaseAccountResetFence` is itself conditional on
`reset_blocked_reason IS NULL`, so a delayed/zombie worker can't clear a block that was placed while its
own write was still in flight. See `server/utils/password-reset-atomic.ts`.

## File manifest (everything in commit `5e8cffc`)

New:
- `app/pages/forgot-password.vue`, `app/pages/reset-password/[token].vue` — the two new public pages.
- `server/api/auth/forgot-password.post.ts`, `server/api/auth/forgot-password/config.get.ts`,
  `server/api/auth/reset-password/[token].get.ts`, `server/api/auth/reset-password/[token].post.ts` —
  the four new routes. All 503 unless `PASSWORD_RECOVERY_ENABLED=true`.
- `server/utils/password-reset.ts` — orchestration (`requestPasswordReset`, `getResetPreview`,
  `confirmPasswordReset`, `resolveRecoveryEligibilityByEmail`). Read this file's header first; it
  documents the anti-enumeration discipline in detail.
- `server/utils/password-reset-atomic.ts` — the raw-SQL atomic fence/generation transitions. Mirrors
  `server/utils/world-invitation-atomic.ts`'s structure exactly; read that file side-by-side if anything
  here is confusing.
- `server/utils/local-sessions.ts` — session custody (see above). Mirrors `eldra-sessions.ts`'s
  REST-based shape for everything except the one atomic issuance statement.
- `server/utils/recovery-pool.ts` — the shared lazy Postgres pool both atomic modules use
  (`ELDRA_RECOVERY_DB_URL`), plus `ConfigurationError`/`withPersistenceFailureHandling`/
  `__setRecoveryPoolForTesting`/`__closeRecoveryPoolForTesting`.
- `scripts/directus/add-eldra-accounts-recovery-fields.mjs`,
  `scripts/directus/create-eldra-local-sessions-schema.mjs`,
  `scripts/directus/create-password-reset-tokens-schema.mjs` — schema, all three appended to
  `scripts/directus/bootstrap.mjs`'s `SCRIPTS` array.
- `scripts/directus/create-eldra-recovery-writer-role.mjs` — provisions the least-privilege
  `eldra_recovery_writer` Postgres role (dry-run by default, `--confirm` to apply). **Not** in
  `bootstrap.mjs` — run manually once per environment, per the existing `create-invitations-writer-
  role.mjs` convention.
- `tests/integration/password-reset-atomic.integration.test.ts`,
  `tests/integration/local-sessions-atomic.integration.test.ts` — real-Postgres integration tests (20
  total), require `ELDRA_RECOVERY_DB_URL`/`ELDRA_RECOVERY_TEST_ADMIN_DB_URL`, run via
  `pnpm run test:integration`, excluded from the default `pnpm run test`.

Modified:
- `server/api/auth/login.post.ts` — captures `reset_generation` before calling Directus, branches to
  the new local-session issuance path for eligible accounts, falls through unchanged for everyone else.
- `server/api/auth/logout.post.ts`, `server/api/auth/me.get.ts` — each gained a local-session branch
  checked first, and a guard at the end of the legacy branch (`if (account.emailVerifiedAt) { deny }`)
  closing the "stale legacy cookie on a now-eligible account" gap.
- `server/utils/authorization.ts` — `resolveAuthenticatedAccount` gained the same local-session-first
  branch and legacy-branch guard, for every other authenticated route.
- `server/api/invitations/[token]/accept.post.ts` — issues a local session directly instead of legacy
  cookies, since a freshly-accepted invitation is recovery-eligible from the moment it's created.
- `server/middleware/authorize.ts` — added the new routes to the public-route allowlist.
- `server/utils/eldra-accounts.ts` — new `EldraAccount` fields (`emailVerifiedAt`, `verifiedEmail`,
  `activeResetTokenHash`, `resetBlockedReason`, `resetGeneration`) and `markAccountEmailVerified`.
- `server/utils/world-invitations.ts` — calls `markAccountEmailVerified` from the fresh-account-creation
  branch of `redeemInvitation` only (never on the existing-account-reuse branch).
- `server/utils/mailer.ts` — added `sendPasswordResetEmail`.
- `app/pages/login.vue` — conditional "Forgot password?" link, shown only when
  `GET /api/auth/forgot-password/config` reports the feature enabled.
- Test files updated to mock the new `local-sessions.ts`/`password-reset.ts` module boundaries:
  `tests/server/utils/authorization.test.ts`, `tests/server/utils/authorization-coalescing.integration.test.ts`
  (despite the name, this one IS part of the default `pnpm run test` run), `tests/server/api/auth/login.post.test.ts`,
  `tests/server/middleware/authorize.test.ts`, `tests/server/utils/eldra-accounts.test.ts` (this last
  one fixed a pre-existing stale assertion unrelated to this session's new code).

## Bugs found during verification, and fixed in this same commit

1. **`revokeAllLocalSessionsForAccount` sent Directus the wrong bulk-update request shape** (split a
   filter into a `query` fetch-option instead of combining it with `data` in the body) — made
   `confirmPasswordReset` fail 100% of the time at the "revoke old sessions" step, before ever touching
   the password. Fixed to look up matching row ids then PATCH each by id, matching every other bulk
   update in this codebase (see `eldra-sessions.ts`'s `revokeEldraSession` for the single-row
   precedent).
2. **`create-eldra-recovery-writer-role.mjs`'s column-scoped grant on `eldra_accounts` omitted
   `updated_at`**, which every atomic transition sets — caused `permission denied for table
   eldra_accounts` on every fence operation. Fixed by adding `updated_at` to the `UPDATE (...)` column
   list in all three places it appears in that script (comment, dry-run array, real statement).
3. **Test-only**: both new integration test files' `seedToken` helper inserted a reset-token row
   without an explicit `id`, assuming a Postgres column default that doesn't exist (Directus generates
   ids at the app layer, not via a DB default). Fixed both files to generate and insert an explicit id.
4. **Cosmetic, left as-is**: `__setPoolForTesting`/`__closePoolForTesting` now collide 3-way across
   `character-resource-atomic.ts`, `password-reset-atomic.ts`, `world-invitation-atomic.ts` (Nuxt
   "Duplicated imports" dev-boot warnings). Pre-existing pattern (was already 2-way before this
   session), harmless — every call site imports explicitly by path.

All three real bugs were re-verified fixed against fresh disposable infra after the fix (not just
re-read) — see Verification below.

## Verification completed (all against disposable Directus 11.12.0 + Postgres 16, torn down after each
round — nothing below touched production)

- ✅ Both integration test files: 20/20 passing.
- ✅ Full happy path through the real app: invitation-accept issues only `eldra_local_session` (never
  legacy cookies); `/api/auth/me` authenticates correctly; anti-enumeration responses are byte-for-byte
  identical for eligible/bogus/legacy-admin emails; a reset link's preview (`GET`) never consumes it,
  confirmed by calling it twice; confirming a reset makes the old password fail and the new one work;
  an already-used link is rejected on both preview and confirm; rate limiting holds requests to 3 token
  rows no matter how many requests arrive; a legacy admin account (no `emailVerifiedAt`) is completely
  unaffected and still gets ordinary `eldra_session`/`eldra_refresh` cookies.
- ✅ **Legacy-cookie-only denial for a recovery-eligible account.** Seeded an account that logged in via
  the legacy path *before* becoming eligible (so it held a real, valid `eldra_session`/`eldra_refresh`
  pair), then flagged it eligible afterward. Presenting only those legacy cookies (no local-session
  cookie at all) to `/api/auth/me` returned `authenticated: false`, with the server actively clearing
  both legacy cookies.
- ✅ **The real login race, with a genuine controlled pause in the actual running handler** (not a
  simulated database-only test). A small disposable reverse proxy delayed one specific downstream call
  inside the real `login.post.ts` request — a call that happens *after* Directus's own `/auth/login`
  had already succeeded. While that real request sat paused mid-handler, a full password reset ran to
  completion on the same account. The paused login then resumed and was correctly rejected (`401`) by
  `issueLocalSessionAtomic`'s generation-mismatch check — no cookies were set, and a direct DB read
  confirmed zero `eldra_local_sessions` rows were ever created.
- ✅ **A provider write that lands but the response errors.** Same proxy technique, this time letting a
  password-change PATCH actually reach and succeed on Directus, then returning a `500` to the app
  anyway. Confirmed: the account was flagged `reset_blocked_reason` and the fence was never released;
  the *old* password now fails and the *new* one works (proving the write really did land, not just
  that the app thinks it might have); a second, independent, still-valid token for the same account was
  refused outright on both preview (`account-blocked`) and confirm (`409`), not merely delayed.
- ✅ **Directus-role rollout gate, tested precisely (see caveat below).** A user created exactly the way
  `redeemInvitation` creates one (`POST /users`, no `role` specified) on a stock, freshly-provisioned
  Directus 11.12.0 instance came back `role: null`, `admin_access: false`, `app_access: false`. That
  user's own raw access token, used directly against Directus (bypassing Nuxt), got `403` on
  `/users`, `/items/eldra_accounts`, `/items/world_invitations`, `/items/eldra_local_sessions`,
  `/roles`; `/users/me` returned only `{id}`. This is Directus's own default-deny behavior for a
  roleless user — safe, and it contradicts the architecture doc's "every Directus user is an
  Administrator" finding (that finding turns out to describe the three originally hand-provisioned
  human/admin accounts, not what a fresh service-token `POST /users` call gets).

## Known gaps — rollout prerequisites, not yet done

1. **Browser walkthrough.** Everything verified above is HTTP/curl-level. The actual
   `app/pages/forgot-password.vue` and `app/pages/reset-password/[token].vue` have never been clicked
   through in a real browser — form validation, the generic post-submit message, the terminal states
   for expired/used/blocked tokens, and the success screen's "Sign In" link are all unverified visually.
2. **Production's `Public` Directus policy has not been checked.** The rollout-gate finding above is
   from a disposable fixture provisioned only by this repo's own schema scripts (nothing in them
   touches `/roles`/`/policies`/`/permissions`). Before trusting that finding for a real rollout
   decision, confirm — read-only — that production's own `Public` policy also carries zero permission
   rows: `GET /permissions` filtered to that policy's id, using the service token. If it has any rows
   at all, re-run the rollout-gate check against production's actual configuration before enabling
   either feature flag there.

Until both of the above are done, **do not set `PASSWORD_RECOVERY_ENABLED=true` or
`INVITATIONS_ENABLED=true` on any real/production environment.**

## If/when rollout is approved

Env vars needed (Dokploy or equivalent):
- `ELDRA_RECOVERY_DB_URL` — the `eldra_recovery_writer` role's own connection string. Provision the
  role first with `node scripts/directus/create-eldra-recovery-writer-role.mjs --confirm` (reads
  `ELDRA_RECOVERY_ADMIN_DB_URL`/`ELDRA_RECOVERY_WRITER_PASSWORD`, both admin-only, used once, never
  held by the running app).
- `PASSWORD_RECOVERY_ENABLED=true` — only after the two gaps above are closed.
- No new `SMTP_*`/`APP_BASE_URL` vars — this feature reuses Eldra's existing SMTP config and
  `APP_BASE_URL`.
- Schema: `node scripts/directus/bootstrap.mjs` now provisions all three new collections/fields
  automatically (idempotent, safe to re-run).

### Manual procedure for an account stuck with `reset_blocked_reason` set

There is no admin UI for this (same posture `world_invitations.needs_review` started with). **Do not
clear this by testing whether the current password works** — that only tells you the state right now,
not whether the flagged write has actually finished; a delayed duplicate of that same write could still
land afterward and silently revert a newer, successful reset. Before clearing anything, get **positive
evidence that the specific flagged operation has either completed or been definitively terminated** —
e.g. Directus's own audit/activity log entry for the `PATCH /users/:id` call around the blocked
timestamp, confirmation from infrastructure/request logs that the call never actually reached Directus,
or confirmation that the process/connection that issued it is no longer running anywhere. Only once
that's established:

```sql
UPDATE eldra_accounts
   SET reset_blocked_reason = NULL,
       active_reset_token_hash = NULL,   -- only if still set from the same incident
       reset_fence_acquired_at = NULL    -- only if still set from the same incident
 WHERE id = '<account id>';
```

Nothing in the codebase does this automatically, by design.

## Things to re-read before changing anything here

- `server/utils/local-sessions.ts` and `server/utils/password-reset-atomic.ts` — both have long header
  comments explaining *why*, not just what. If a change seems to simplify one of the mechanisms above,
  it is very likely reintroducing one of the four rejected earlier designs.
- `server/utils/world-invitation-atomic.ts` — the direct structural precedent for
  `password-reset-atomic.ts`; useful to diff against if something here is confusing.
- `.github/docs/architecture/scene-graph.md` and the root `CLAUDE.md` / `.github/copilot-instructions.md`
  — unrelated to this feature, but binding for anything else you touch in this repo.
