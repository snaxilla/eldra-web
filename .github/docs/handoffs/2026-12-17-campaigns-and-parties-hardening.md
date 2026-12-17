# Handoff: Campaigns & Parties — placement/history atomicity hardening (2026-12-17)

Written for a fresh Claude Code session (or Sam) with no memory of this work. Read this before
touching anything in `server/utils/character-campaign-placements.ts`,
`server/utils/character-campaign-placement-atomic.ts`, or deploying Campaigns & Parties.

## Status at a glance

- **Feature is implemented, tested on disposable infrastructure, and committed locally. NOT pushed,
  NOT deployed, NO production changes of any kind.**
- Commit: `a484dda` — `feat(campaigns): harden placement/history atomicity and finish Party movement
  history` (this machine's `main`). Parent: `fe13b1d` (`feat(campaigns): add Campaigns & Parties
  foundation`), which is already on `origin/main` — `a484dda` is one commit ahead, unpushed.
- **Follow-up commit, same day**: the cache-coherency fix described below (read-path retargeting onto
  `character-campaign-placement-atomic.ts`, the `character_party_placement_history` `SELECT` grant,
  and new "Read-path cache coherency" regression tests) — see this doc's own "Follow-up, same day"
  section below for the full writeup, and `git log` for the exact hash on top of `a484dda`.
- All unrelated working-tree changes present before this pass (scene-graph docs, the authored-dice
  renderer work, the media-world-scope backfill script, etc.) were deliberately left uncommitted and
  untouched — check `git status` before assuming this commit's file list is the whole working tree.
- **This commit introduces a new hard runtime dependency**: every Campaign/Party placement write
  (assign, move, unassign, and the archive/removal cascades below) now requires
  `ELDRA_CAMPAIGN_PLACEMENT_DB_URL` to be configured wherever this code runs. It is **not yet
  configured anywhere**, including production. Until the steps below are done, deploying this commit
  to an environment without that var will make every Campaign/Party assignment call fail (see
  "Effect of a missing/unavailable placement DB connection" below for exactly which operations break
  vs. degrade gracefully).

## What changed, and why

`recordPartyTransition` used to write Party-history as a best-effort POST *after* the placement
mutation had already committed — a failure there could leave a successful move with permanently
missing history. Separately, `getEffectiveCharacterPlacement`'s stale-Party-cleanup (and
`unpartyActivePlacementsForParty`'s cascade) PATCHed `party_id` by row id with no re-check that the
row's live state still matched what was read earlier — a newer, valid write from a concurrent request
could be silently clobbered.

Both are fixed by one new module, `server/utils/character-campaign-placement-atomic.ts`, following
this codebase's own established `*-atomic.ts` convention (`character-resource-atomic.ts`,
`local-sessions.ts`): a lazy `pg.Pool`, hand-written parameterized SQL in real transactions, a
`ConfigurationError`/`withPersistenceFailureHandling` wrapper, and a
`__setCampaignPlacementPoolForTesting`/`__closeCampaignPlacementPoolForTesting` test seam. Three
functions — `insertPlacementAtomic`, `movePartyAtomic`, `endPlacementAtomic` — each do the placement
mutation and its history row in ONE transaction, and `movePartyAtomic`/`endPlacementAtomic` take a
real `SELECT ... FOR UPDATE` row lock and read the row's *live* state before writing, instead of
trusting a caller-supplied snapshot. All five write call sites in `character-campaign-placements.ts`
(`assignCharacterPlacement`'s two branches, `endPlacementRow`, `unpartyActivePlacementsForParty`,
`getEffectiveCharacterPlacement`'s stale-Party-cleanup) are retargeted onto it.

Verified on disposable Directus + Postgres: 48/48 `campaigns-and-parties.integration.test.ts` tests
(including 3 new atomic/forced-failure/controlled-interleaving tests) and the full 35-test ownership
suite pass deterministically across repeated runs; lint/typecheck clean on every touched file.

### Follow-up, same day: READS retargeted too (production cache-coherency fix)

A second, separately-discovered defect: Directus's own GET-response cache (`CACHE_ENABLED=true`,
`CACHE_AUTO_PURGE=true` in production) invalidates only as a side effect of its `ItemsService`
create/update/delete calls — this feature's raw-SQL writes above never touch `ItemsService`, so they
never trigger that invalidation. A previously-cached `GET /items/character_campaign_placements` (or
`character_party_placement_history`) query could return stale data indefinitely after a genuinely
committed write, until some *unrelated* Directus write anywhere triggered a blanket cache clear.
Confirmed in production (a committed assignment/move leaving the roster reading "0 placed") and
reproduced directly against a disposable instance with matching cache config.

Fix: `character-campaign-placement-atomic.ts` gained six more functions —
`readActivePlacementForEntityAtomic`, `readPlacementHistoryForEntityAtomic`,
`readActivePlacementsForCampaignAtomic`, `readActivePlacementsForPartyAtomic`,
`readPartyHistoryForEntityAtomic`, `readPartyHistoryForCampaignAtomic` — and every read of these two
tables in `character-campaign-placements.ts` (`getActivePlacementForEntity`,
`listPlacementHistoryForEntity`, `listActivePlacementsForCampaign`, both end-cascades,
`unpartyActivePlacementsForParty`, `listPartyHistoryForEntity`, `listPartyHistoryForCampaign`) is
retargeted onto them — mirroring `character-resource-atomic.ts`'s own `readCharacterResourcesAtomic`
precedent for the identical bug class. Every OTHER table this feature touches (`entities`, `campaigns`,
`parties`, `campaign_memberships`) still reads through ordinary `directusServiceRequest`, unchanged —
those writes go through `ItemsService` and invalidate the cache correctly on their own.
`server/utils/directus-row.ts`'s `asStringOrNull` was also extended to handle native `Date` instances
(`pg` returns `timestamptz` columns as `Date`, not strings, unlike Directus's own REST responses).
**This changes the grants required — see the updated section 3 below**, which now needs `SELECT` on
`character_party_placement_history` too, not only `INSERT`. New regression coverage in
`campaigns-and-parties.integration.test.ts`'s "Read-path cache coherency" describe block primes a
stale Directus-cached read, performs the real write, then asserts the real app read path is fresh
immediately — covering assignment, Party move, and unassignment/history.

## File manifest (commit `a484dda`)

New:
- `server/utils/character-campaign-placement-atomic.ts` — the atomic module above.
- `server/utils/directus-row.ts` — shared `DirectusRow`/`DirectusItemResponse`/
  `DirectusListResponse`/`asStringOrNull` types, factored out of `campaigns.ts`/`parties.ts`/
  `character-campaign-placements.ts`'s own ad hoc `any` casts.
- `scripts/directus/create-eldra-campaign-placement-writer-role.mjs` — provisions the new
  least-privilege `eldra_campaign_placement_writer` Postgres role. **Not** in `bootstrap.mjs` — run
  manually once per environment, same convention as `create-eldra-recovery-writer-role.mjs`.

Modified:
- `server/utils/character-campaign-placements.ts` — retargeted onto the atomic module; also carries
  the Party movement history read/write logic (`character_party_placement_history`,
  `listPartyHistoryForEntity`/`listPartyHistoryForCampaign`) from the prior session's work on this
  branch.
- `server/utils/campaigns.ts`, `server/utils/parties.ts` — minor cascade/typing fixes from the same
  prior-session pass (actor-account threading into `archiveParty`, `any` cleanup via
  `directus-row.ts`).
- `scripts/directus/create-campaigns-schema.mjs` — adds the `character_party_placement_history`
  collection/fields. Already appended to `bootstrap.mjs`'s `SCRIPTS` array (as `create-campaigns-
  schema.mjs`, from the original `fe13b1d` commit — unchanged by this pass).
- `app/pages/worlds/[id]/campaigns/[campaignId].vue`, `app/pages/worlds/[id]/campaigns/index.vue`,
  `app/components/characters/SheetCampaignPlacement.vue` — UI for Party movement history.
- `server/api/worlds/[id]/campaigns/[campaignId]/parties/[partyId]/archive.post.ts` — threads
  `principal.accountId` into `archiveParty`.
- `tests/integration/campaigns-and-parties.integration.test.ts` — +3 new tests, and one pre-existing
  concurrency test (`single active placement is enforced under concurrent requests`) was rewritten to
  use a controlled interleaving (gate-one-SQL-statement-via `Client.prototype.query` spy, same
  technique `world-invitation-atomic.integration.test.ts` established) instead of a bare
  `Promise.allSettled` race, because the new atomic insert path commits fast enough that the old
  timing-dependent race no longer reliably collides at the database level — not a correctness
  regression, just restored the test's own intended determinism.

Already committed in `fe13b1d`, unchanged by this pass, still relevant to deployment:
- `scripts/directus/create-campaign-placement-unique-index.mjs` — the partial unique index (see
  step 2 below).

## Known stale comments (not fixed — doc-only, flagging for whoever touches these next)

- `create-campaign-placement-unique-index.mjs`'s own header says "NO NEW RUNTIME DATABASE ROLE OR
  GRANT IS NEEDED... this feature's writes go through ordinary `directusServiceRequest` POST/PATCH
  calls." **This is now false** — this commit adds exactly that runtime role/grant. Left unedited
  since it's a comment in an already-committed, unrelated-to-this-pass commit; update it next time
  that file is touched.
- The same script's header also says "THIS SCRIPT HAS NOT BEEN RUN WITH `--confirm` AGAINST ANY
  ENVIRONMENT BY ITS OWN AUTHOR" — it has been, against the disposable instance (confirmed directly:
  `uq_character_campaign_placements_active_entity` exists there today). Stale from before that
  verification; also not fixed here.

## Which ownership/member-removal operations invoke placement cleanup

Five existing call chains reach into `character-campaign-placements.ts`'s write paths (all now behind
the atomic module):

1. **`character-ownership.ts`'s `assignCharacterOwner` (transfer) / `unassignCharacterOwner`** →
   `reconcilePlacementAfterOwnershipChange` → (when the transfer/unassignment invalidates the
   placement) `endPlacementRow` → `endPlacementAtomic`. Awaited with `.catch(error => console.error
   (...))` at the ownership-module call site — best-effort, never blocks the ownership change itself.
2. **`campaigns.ts`'s `removeCampaignMember`** → `endActivePlacementsForOwnerInCampaign` → per
   matching row, `endPlacementRow` → `endPlacementAtomic`, each row wrapped in its own
   `.catch(console.error)` inside the loop.
3. **`campaigns.ts`'s `archiveCampaign`** → `endActivePlacementsForCampaign` → same per-row
   `endPlacementRow`/`.catch` shape as #2, for every active placement in that Campaign regardless of
   owner.
4. **`parties.ts`'s `archiveParty`** → `unpartyActivePlacementsForParty` → per matching row,
   `movePartyAtomic` (conditional party_id clear, `expectedPartyId` = the Party being archived) — logs
   and continues on failure, does not throw.
5. **`world-memberships.ts`'s `removeMember`** → `campaigns.ts`'s
   `removeAccountFromAllCampaignsInWorld` → calls `removeCampaignMember` (chain #2) once per active
   Campaign membership the removed Account held, each independently `.catch(console.error)`'d.

Separately, **every read path** (`getEffectiveCharacterPlacement`, called by the Campaign roster route
and the character sheet's placement display) opportunistically self-heals on read: a stale-owner/
stale-Campaign row is ended (`endPlacementAtomic`) and a stale-Party reference is cleared
(`movePartyAtomic`, conditional) — this is belt-and-suspenders, not a cascade, and correctness has
never depended on it succeeding.

### Effect of a missing/unavailable `ELDRA_CAMPAIGN_PLACEMENT_DB_URL`

- **Direct writes break outright.** `assignCharacterPlacement` (both branches) and
  `unassignCharacterPlacement` call `endPlacementRow`/`movePartyAtomic`/`insertPlacementAtomic`
  directly, with no `.catch` — a `persistence-unconfigured` result is turned into a thrown `500`
  (`createError`) that propagates straight to the API caller. **Without this env var, a user cannot
  assign, move, or unassign a character into/out of a Campaign or Party at all.**
- **Cascades degrade gracefully, exactly as before.** Chains #2–#5 above already wrapped each row's
  cleanup in `.catch(console.error)` before this pass; that's unchanged. Archiving a Campaign,
  removing a Campaign member, archiving a Party, or removing a World member will all still *succeed*
  at their own primary write (the Campaign/membership/Party row itself updates) even if every
  placement-cleanup row attempt underneath them fails — it just logs and leaves those rows as stale
  `status='active'` in storage.
- **Reads stay correct regardless.** `getEffectiveCharacterPlacement` returns `null` (or a
  `partyId: null` placement) based on the *owner/Campaign/Party validity check itself*, not on whether
  its own opportunistic cleanup write succeeds — the `.catch`/`!result.ok` branches still return the
  corrected value even when the underlying atomic write failed or was unconfigured. So a missing DB
  URL never causes a stale placement to *appear* valid on read; it only means the stale row sits
  un-rewritten in storage until the URL is configured and something re-triggers its cleanup (the next
  read, or the next successful run of the owning cascade).

## Deployment handoff

**This feature's rollout order is the REVERSE of CLAUDE.md's generic "deploy, then migrate"
checklist**, and deliberately so: once this commit's code is live, placement writes have a hard,
non-optional dependency on the new role/env var (see above — no graceful fallback exists). Provisioning
everything *before* the new code goes live avoids any window where Campaign/Party assignment is
broken in production. Do these five steps in this exact order; do not deploy the app before step 4 is
done.

All values below are verified directly against this VPS's actual running infrastructure (Dokploy swarm
services + the `ledouxvps-directus-ugxbsg` compose stack) — nothing here is a placeholder guessed from
convention alone.

### 0. Preconditions (read-only checks, not changes)

- Confirm which commit is actually live right now: check Dokploy's build/deploy history for the
  `ledouxvps-eldraweb-tgixbr` service against `git log --oneline`. `origin/main` already includes
  `fe13b1d` (the original Campaigns & Parties foundation) — if that was already deployed, the
  `campaigns`/`parties`/`character_campaign_placements` collections may already exist in production.
  Step 1 below is idempotent either way, so this only affects how much "new" output you should expect
  to see.
- The production Postgres is reachable, from containers on the `eldra-postgres-private` Docker
  network (Swarm overlay, confirmed `Attachable: true`), at host `ledouxvps-directus-ugxbsg-database-1`,
  port `5432`, database `directus`. The live app service (`ledouxvps-eldraweb-tgixbr`) is already
  attached to this same network — that's how its existing `ELDRA_RESOURCE_DB_URL` /
  `ELDRA_WORKSPACE_DB_URL` / `ELDRA_RECOVERY_DB_URL` / `ELDRA_INVITATIONS_DB_URL` already reach this
  same Postgres today, each as its own `eldra_<feature>_writer` role. This pass's new role/var follow
  that exact, already-established naming and network pattern.

### 1. Schema provisioning

`create-campaigns-schema.mjs` (the `character_party_placement_history` collection/fields this pass
adds) is already appended to `scripts/directus/bootstrap.mjs`'s `SCRIPTS` array from the original
`fe13b1d` commit — nothing to add there. `bootstrap.mjs` talks to Directus's own HTTPS REST API, not
Postgres directly, so it only needs outbound HTTPS to `DIRECTUS_URL` and a token — no private-network
container is required for this step; it can run from any host with network access to Directus
(including the Dokploy host's own shell), reusing the SAME `DIRECTUS_URL`/`DIRECTUS_TOKEN` already
configured on the running `ledouxvps-eldraweb-tgixbr` service.

```
DIRECTUS_URL="https://directus.theledouxs.com" \
DIRECTUS_TOKEN="<the same admin/service token already in ELDRA eldraweb's own DIRECTUS_TOKEN>" \
node scripts/directus/bootstrap.mjs
```

Idempotent — safe to run even if some or all of this already exists. Confirm it logs
`Campaigns & Parties schema is ready.` (from `create-campaigns-schema.mjs`'s own final line) without
errors.

### 2. Partial unique-index creation

`create-campaign-placement-unique-index.mjs` is real DDL against Postgres directly (`CREATE UNIQUE
INDEX CONCURRENTLY IF NOT EXISTS uq_character_campaign_placements_active_entity ...`) — it needs the
private network and reads `ELDRA_CAMPAIGN_SCHEMA_DB_URL` (an admin/schema-owner connection string,
used once, never persisted). Must run AFTER step 1 (the collection must exist) and BEFORE any traffic
exercises the new code.

```
docker run --rm \
  --network eldra-postgres-private \
  -v /opt/eldra/eldra-web:/app \
  -w /app \
  node:22-alpine \
  node scripts/directus/create-campaign-placement-unique-index.mjs
```

That's the dry run (default — prints the exact statement, makes no connection). Review the printed
statement, then re-run with `--confirm` and the admin URL supplied ad hoc on the command line only
(never written to a file, never exported into a shell profile):

```
docker run --rm \
  --network eldra-postgres-private \
  -v /opt/eldra/eldra-web:/app \
  -w /app \
  -e ELDRA_CAMPAIGN_SCHEMA_DB_URL="postgres://<admin-role>:<admin-password>@ledouxvps-directus-ugxbsg-database-1:5432/directus" \
  node:22-alpine \
  node scripts/directus/create-campaign-placement-unique-index.mjs --confirm
```

Use the same admin/superuser Postgres credential already used for provisioning the other
`eldra_*_writer` roles on this database (whatever that was for `eldra_recovery_writer`/
`eldra_invitations_writer`) — do not invent a new admin credential for this one step. `IF NOT EXISTS`
makes this safe to re-run.

### 3. `eldra_campaign_placement_writer` provisioning, exact grants

`create-eldra-campaign-placement-writer-role.mjs` provisions the new least-privilege role. Dry run
first (default, no `--confirm`, prints these exact statements and makes zero connections):

```
GRANT CONNECT ON DATABASE <database> TO eldra_campaign_placement_writer;
GRANT USAGE ON SCHEMA public TO eldra_campaign_placement_writer;
GRANT SELECT, INSERT, UPDATE ON character_campaign_placements TO eldra_campaign_placement_writer;
GRANT SELECT, INSERT ON character_party_placement_history TO eldra_campaign_placement_writer;
```

`character_campaign_placements` gets full table-level SELECT/INSERT/UPDATE (this role owns every
write to it — insert a new active span, conditionally move/clear `party_id`, end a span).
`character_party_placement_history` gets INSERT (append-only, never updated/deleted once written)
**plus SELECT**, as of the cache-coherency follow-up above —
`readPartyHistoryForEntityAtomic`/`readPartyHistoryForCampaignAtomic` now read this table directly
through this same role/pool, replacing the Directus-REST reads that were vulnerable to Directus's own
response cache never being invalidated by this module's raw-SQL writes. No DELETE on either table; no
access to any other table.

**If this role was already provisioned under the OLDER grant set (INSERT-only on
`character_party_placement_history`) before this follow-up**, re-run step 3 below with `--confirm` —
the script's `GRANT` statements are idempotent, so this is safe to apply as a follow-up without
re-creating the role or touching its password. Until the `SELECT` grant is applied, every read of
`character_party_placement_history` (Party movement history displays) will fail with a Postgres
permission error, not silently degrade.

Run it:

```
docker run --rm \
  --network eldra-postgres-private \
  -v /opt/eldra/eldra-web:/app \
  -w /app \
  node:22-alpine \
  node scripts/directus/create-eldra-campaign-placement-writer-role.mjs
```

Review the dry-run output, pick a strong password for the new role via your own secret-management
process (e.g. `openssl rand -hex 32`), then apply:

```
docker run --rm \
  --network eldra-postgres-private \
  -v /opt/eldra/eldra-web:/app \
  -w /app \
  -e ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL="postgres://<admin-role>:<admin-password>@ledouxvps-directus-ugxbsg-database-1:5432/directus" \
  -e ELDRA_CAMPAIGN_PLACEMENT_WRITER_PASSWORD="<the new password you just generated>" \
  node:22-alpine \
  node scripts/directus/create-eldra-campaign-placement-writer-role.mjs --confirm
```

(`ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL` falls back to `DIRECTUS_ADMIN_DB_URL` if you already have that
set as a standing convention for this kind of script — the script checks both, in that order; neither
is read by any runtime server code, only by this one-off script.) The script prints a final line
naming the connection-string shape to build (`postgres://eldra_campaign_placement_writer:<password>@
<host>:<port>/<database>`) without ever printing the password itself — assemble the real
`ELDRA_CAMPAIGN_PLACEMENT_DB_URL` value yourself from the password you generated above, and do not
paste it back into this terminal/log once assembled.

### 4. `ELDRA_CAMPAIGN_PLACEMENT_DB_URL` in Dokploy

In Dokploy, open the `ledouxvps-eldraweb-tgixbr` service's **Environment** settings (the same place
`ELDRA_RESOURCE_DB_URL`/`ELDRA_WORKSPACE_DB_URL`/`ELDRA_RECOVERY_DB_URL`/`ELDRA_INVITATIONS_DB_URL`
already live) and add:

```
ELDRA_CAMPAIGN_PLACEMENT_DB_URL=postgres://eldra_campaign_placement_writer:<password>@ledouxvps-directus-ugxbsg-database-1:5432/directus
```

using the password generated in step 3. **Never** set `ELDRA_CAMPAIGN_PLACEMENT_ADMIN_DB_URL` or
`ELDRA_CAMPAIGN_SCHEMA_DB_URL` here — those are migration-admin credentials for the one-off scripts
above, used once from an ad hoc container, and must never be held by the running app. Save, and plan
to restart/redeploy the service so it picks up the new variable (this can happen together with step 5,
not as a separate restart, if you deploy immediately after).

### 5. Deployment and the remaining browser checks

Deploy this commit (`a484dda`, currently local-only — push it to `origin/main` first, then trigger
Dokploy's normal deploy flow for `ledouxvps-eldraweb-tgixbr`, unchanged from how every other deploy to
this service already works). Steps 1–4 above must already be done before this deploy goes live, per
the reversed-order rationale at the top of this section.

After deploying:
- Verify schema-dependent behavior actually works, not just that the app boots (per CLAUDE.md's own
  Deployment Checklist): assign a real character to a Campaign/Party, move it between Parties, archive
  a Party, remove a Campaign member, and confirm each lands correctly and the Party-history list shows
  the expected entries.
- **Outstanding, not done in this pass, same as the prior session's report**: the V2/legacy Character
  Sheet's own visual display of Campaign/Party placement has never been clicked through in a real
  browser (only verified at the HTTP/integration level). This needs Sam's own manual walkthrough once
  this is deployed, same caveat as before — this pass did not attempt it again.
- The two stale comments noted above (`create-campaign-placement-unique-index.mjs`'s header) are
  worth fixing next time that file is touched, but are not blocking.

## Things to re-read before changing anything here

- `server/utils/character-campaign-placement-atomic.ts` — full header explains why atomicity requires
  raw SQL here (Directus's filtered PATCH is provably non-atomic) and what each of the three functions
  guards against.
- `server/utils/character-resource-atomic.ts` / `server/utils/local-sessions.ts` — the direct
  structural precedents this module mirrors.
- `.github/docs/handoffs/2026-12-14-password-recovery.md` — the template this document follows; also
  the precedent for "admin DB URL used once, ad hoc, never held by the running app."
