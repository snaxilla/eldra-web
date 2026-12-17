# Campaigns & Parties — handoff

Status after initial implementation + integration-test verification. Not deployed; no
production migration run.

## Outstanding

- **Browser verification not done.** No browser tool was available in this session, and
  the running dev server's Directus instance does not have the new schema provisioned
  (only the disposable instance does). All verification is at the route-handler/service
  level (`tests/integration/campaigns-and-parties.integration.test.ts`), not an actual
  browser session.

## New lint findings (not sibling-pattern baseline — these are new files)

`pnpm run lint` on the brand-new files in this slice, reported as-is:

| File | `@typescript-eslint/no-explicit-any` errors |
|---|---|
| `server/utils/campaigns.ts` | 12 |
| `server/utils/character-campaign-placements.ts` | 10 |
| `server/utils/parties.ts` | 7 |
| `app/pages/worlds/[id]/campaigns/[campaignId].vue` | 15 |
| `app/pages/worlds/[id]/campaigns/index.vue` | 4 |
| `app/components/characters/SheetCampaignPlacement.vue` | 1 |

**49 new `any` errors total**, all at the Directus-response boundary (`const res: any =
await directusServiceRequest(...)`, which itself has no return type). This matches an
existing codebase-wide idiom, but that similarity does not make these 49 occurrences
pre-existing debt — they are new errors introduced by this work and are listed here
rather than waved off. `server/utils/campaign-authorization.ts`,
`app/lib/eldra/world-campaign-eligibility.ts`, every new route file under
`server/api/worlds/[id]/campaigns/**`, both new `scripts/directus/*.mjs` files, and the
new integration test file are lint-clean (0 errors/warnings).

Every *edited* pre-existing file (`authorization.ts`, `character-ownership.ts`,
`world-memberships.ts`, the member-delete route, `sheet-v2.vue`, legacy `sheet.vue`,
`WorldWorkspaceSidebar.vue`, `bootstrap.mjs`, the accountId.delete test) was checked with
`git stash`-based before/after `eslint` runs: identical error/warning counts before and
after every edit — zero new issues from those edits specifically.

## Known design gap: Party moves do not preserve movement history

A Campaign-level move ends the old placement row and inserts a new one, so moving
between Campaigns is fully auditable. A **Party-level** move (same Campaign, different
Party) instead `PATCH`es `party_id` on the existing active row in place
(`assignCharacterPlacement`'s same-Campaign branch). This means **no record is kept of
which Parties a character was in before the current one** — if a character moves
Party A → Party B → Party A again, nothing shows it was ever in Party A the first time.
This was a deliberate simplification (keeps the single-active-row invariant trivial to
reason about) but it is a real gap against "preserve history" if Party-level history
ever matters; flagging rather than fixing now.

## Concurrency: what was actually tested

Only **one** genuine concurrency scenario was exercised against the real database, with
the partial unique index applied: two `assignCharacterPlacement` calls fired in parallel
(`Promise.allSettled`, not sequential `await`) for the same **never-before-placed**
character, into two different Campaigns. One succeeds, the other gets a real `409` from
a real Postgres unique-violation.

**Not tested under true concurrency** (all of these were exercised only sequentially —
i.e., correctness of each operation in isolation, not a race between two simultaneous
calls):
- Two concurrent **moves** of an already-placed character (where `existing` is non-null,
  so the code path ends the old row before inserting — different code path from the one
  concurrency test above).
- Concurrent **archive Campaign** racing an **assign** into that same Campaign.
- Concurrent **remove Campaign member** racing an **assign** for that member's character.
- Concurrent **Party archive** racing a **Party move**.
- Concurrent **duplicate/retried** identical assign requests (idempotency was verified
  with sequential retries only, not two identical calls fired at once).

## Migration scripts and required order

Against the target's real `DIRECTUS_URL`/`DIRECTUS_TOKEN` and Postgres connection — not
run against any real environment as part of this session:

```
node scripts/directus/bootstrap.mjs
ELDRA_CAMPAIGN_SCHEMA_DB_URL=<target postgres connection string> \
  node scripts/directus/create-campaign-placement-unique-index.mjs --confirm
```

Order matters: the second script's raw DDL targets `character_campaign_placements`,
which the first script (via `create-campaigns-schema.mjs`) creates.
