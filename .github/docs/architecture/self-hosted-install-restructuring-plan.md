# Self-hosted installation and backend restructuring — future plan

> **STATUS: DEFERRED. Do not start this refactor yet.**
>
> Decision (Sam): defer until Eldra has its intended beta features, has been
> played in-house with real players, and the critical issues from that play are
> resolved. This becomes a **dedicated milestone after the in-house beta and
> before a publicly supported self-hosted release.**
>
> Preserved as the future implementation plan. Findings are from a read-only
> audit of the repository; nothing here has been implemented or verified at
> runtime. Re-verify the inventory before starting — it will have drifted.

## Interim rules while features continue

These apply to ordinary feature work until the milestone starts. They keep the
future restructuring cheap without doing any of it now.

- Keep every provisioning/upgrade step **in the repository** (script + doc), never
  only in a handoff or chat.
- **Reuse existing infrastructure** (existing pools, scripts, helpers) where
  appropriate; do not invent a new mechanism per feature.
- Do **not** introduce deployment-specific assumptions: no production hostnames or
  URL defaults, no `/opt/eldra/...` paths, no container/network names, no
  dependence on saved root secret files or hand-configured Directus policies.
- A feature that needs a new database role/pool should say so explicitly in its
  rollout doc, with exact grants, and be listed in the inventory below.
- Never remove transactions, weaken authorization, use a superuser at runtime,
  disable caching globally, or expose provider/service credentials to clients as a
  way of "simplifying" setup.

## Goal

> A reasonably technical self-hoster gets a clean Eldra instance working from
> **one page** of setup notes — no chat history, no hand-written SQL, no separate
> provisioning ceremony per feature.

Directus is the current backend adapter, not a permanent dependency or Eldra's
identity. Renaming env vars or wrapping Directus calls does **not** make Eldra
backend-independent.

## 1. Evidence: where things stand (audit)

### Install is not reproducible from the repo today

- `maps` and `map_pins` are only altered by scripts; no script creates them.
  `worlds`, `entities`, `block_instances` are created only by root `*.sh` scripts
  with placeholder/hard-coded hosts.
- ~9 further collections read by the server have no provisioning script
  (`app_settings`, `articles`, `classes`, `spells`, `eras`, `events`,
  `entity_actions`, `entity_statblocks`, `monster_profiles`); some may be dead
  routes — classify first.
- No `.env.example`; `README.md` is the unmodified Nuxt starter.
- `bootstrap.mjs` omits 8 scripts (5 role scripts, 2 unique-index scripts,
  `add-media-folders-restrict-fk.mjs`). The resource-writer role has **no
  executable script** — its grants exist only as a comment in
  `create-resources-unique-index.mjs`.
- Production defaults leak into code: `nuxt.config.ts` and
  `scripts/directus/lib/schema-helpers.mjs` default `DIRECTUS_URL` to the
  production domain (scripts silently target production if unset). `/opt/eldra/...`
  is hard-coded in 29 server files. Root `*.sh` contain `traefik.me` hosts.
- The public `directusUrl` is shipped to the browser and used by
  `BlockRenderer.vue` and `EntityBlockCard.vue`.
- No startup config validation and no health/readiness endpoint.
- Realtime bridges (map, roll, inventory transfer) are in-process SSE:
  **single instance only**, undocumented.
- The image contains only `.output` — no scripts, no source, no pnpm — so every
  provisioning step needs a source checkout.

### Dependency map

| Concern | Directus | Direct PostgreSQL | Independent |
|---|---|---|---|
| Password login/refresh | `/auth/login`, `/auth/refresh`, `/users/me`; raw tokens in cookies | — | — |
| OIDC | session rows via REST | — | `openid-client`, provider-neutral |
| Recovery sessions | token reads + password write via Directus | local sessions, reset fence | — |
| Accounts/grants/memberships | stored via REST; user search on `directus_users` | invitation acceptance | `can()` policy is pure |
| Domain data | REST, 335 `/items/` call sites in ~158 of 421 server files | resources, workspaces, placements, layer stack | — |
| Files/media | upload, transforms, storage | — | `/api/assets` authorization proxy |
| Map tiles | — | — | local disk (`ELDRA_MAP_TILES_ROOT`) |
| 5e data | — | — | operator dataset on hard-coded paths |
| Schema provisioning | `/collections`, `/fields` | role/index scripts | — |

**A Directus-free install does not exist today.** Directus is the credential
verifier, user directory, file store, schema owner and main data path.

### Runtime database pools (inventory at time of audit — verify)

| Env var | Role | Provisioning script |
|---|---|---|
| `ELDRA_RESOURCE_DB_URL` | `eldra_resource_writer` | none (comment only) |
| `ELDRA_WORKSPACE_DB_URL` | `eldra_workspace_writer` | `create-workspace-entity-writer-role.mjs` |
| `ELDRA_INVITATIONS_DB_URL` | `eldra_invitations_writer` | `create-invitations-writer-role.mjs` |
| `ELDRA_RECOVERY_DB_URL` | `eldra_recovery_writer` | `create-eldra-recovery-writer-role.mjs` |
| `ELDRA_CAMPAIGN_PLACEMENT_DB_URL` | `eldra_campaign_placement_writer` | `create-eldra-campaign-placement-writer-role.mjs` |
| `ELDRA_MAP_STACK_DB_URL` | `eldra_map_stack_writer` | `create-eldra-map-stack-writer-role.mjs` |

Each also needs an admin URL (`ELDRA_*_ADMIN_DB_URL` or `DIRECTUS_ADMIN_DB_URL`) and
a password variable. None run from `bootstrap.mjs`.

Several tables are written both by raw SQL and by Directus REST
(`eldra_accounts`, `world_memberships`, `world_invitations`, local sessions, reset
tokens, content-workspace tables, `block_instances`). That dual path is the
structural cause of both the role sprawl and the Directus response-cache
stale-read bugs.

### Configuration inventory

Essential: Directus URL/token (adapter-only), database URLs, public URL
(`APP_BASE_URL` / `NUXT_PUBLIC_SITE_URL` / code also reads `APP_URL` — three names),
storage location.

Optional groups (validate all-or-none): `SMTP_*` (6) with
`INVITATIONS_ENABLED` / `PASSWORD_RECOVERY_ENABLED`; `OIDC_*` (4); 5etools paths
(`ELDRA_5ETOOLS_DATA_DIR`, `_CLASS_DATA_DIR`, `_IMG_DIR`, `_SPELL_SOURCE_LOOKUP`);
dataset-update token (`ELDRA_DATASET_UPDATE_TOKEN` / `IMPORT_DATASET_TOKEN` alias).

Advanced/dev: `ELDRA_EFFECTIVE_CONTENT`, `ELDRA_ROLL_PERF_VERBOSE`, `*_TEST_*`.

Undocumented Directus-side requirements that affect correctness: `CACHE_ENABLED`,
`CACHE_STORE`, `CACHE_AUTO_PURGE`, storage adapter, admin bootstrap, roles and
policies (every live Directus user is Administrator —
`ownership-and-permissions.md` §2.7).

### Least privilege, assessed

Per-feature roles do not isolate anything inside one Node process that holds all
six credentials plus an admin-equivalent `DIRECTUS_TOKEN`; they add operator cost.
Boundaries that **do** merit separate credentials:

1. **Runtime vs migration/owner** (DDL, `CREATE ROLE`, ownership never at runtime).
2. Directus's own DB user while Directus remains.
3. A future separately deployed auth service (not now).

Plan: one `eldra_app` login role (DML on Eldra tables only, no DDL, no ownership, no
`directus_*` access; keep column-level grants where they express real intent, e.g.
reset-fence columns). Optional NOLOGIN domain roles may document intent but must be
labelled documentation, not isolation. Each feature migration grants to `eldra_app`;
adding a feature creates no operator task.

## 2. Sources of installation complexity (ranked)

1. No authoritative schema in the repo.
2. Directus owns the schema but correctness needed raw SQL → two access paths per
   table, one role per feature, cache-bypass bugs.
3. Scattered provisioning; ordering lives in per-feature handoffs (the layer-stack
   rollout deliberately contradicts "deploy, then bootstrap").
4. All tooling needs checkout + Node + pnpm + `.env`.
5. Hard-coded deployment environment (URLs, paths, hosts).
6. Identity bootstrap ceremony (create Directus user → list ids → run script).
7. Script-only rules-package publishing; licensed dataset on a fixed host path.
8. No startup validation or readiness endpoint.
9. Duplicate variable names.
10. Undocumented single-instance constraint.

## 3. Recommended target architecture — Option B

**Eldra-owned PostgreSQL schema with versioned migrations; Directus kept as a
transitional adapter and removed subsystem by subsystem.**

Alternatives rejected: **A** (automate the Directus path only) leaves the dual
access paths and never yields a Directus-free install; **C** (one-shot Directus
removal) is too large and would block the roadmap.

- **Persistence:** one pool module on `DATABASE_URL`; the six atomic modules switch
  pool source only (all `FOR UPDATE` / expected-revision logic unchanged). Then move
  REST reads of SQL-written tables onto the same pool — eliminating the cache
  problem by construction, not by disabling caching.
- **Migrations:** versioned SQL shipped *in the image*, runner with an
  `eldra_schema_migrations` table and advisory lock. `0001_baseline.sql` captured
  from a restored copy of the real schema in a disposable environment. Existing
  installs use an **adopt** mode (verify matches baseline, mark applied, alter
  nothing). Expand-then-contract releases. App reports not-ready if schema is
  older than required. *Unverified:* whether Directus serves `/items` for tables it
  did not create without collection metadata — Phase 1 must prove or register it.
- **Identity:** native credentials (`eldra_credentials`, argon2id) alongside OIDC;
  every provider gets an Eldra session (`eldra_sessions`); raw Directus tokens leave
  cookies. Directus login stays as a legacy verifier with lazy hash capture; reset
  covers the rest.
- **Assets:** `eldra_assets` metadata + storage adapter (local filesystem default,
  S3-compatible optional); transforms via `sharp` (already a dependency); import
  from `directus_files` preserving uuids so existing references stay valid.
- **Config:** one typed config module validated at boot (optional groups
  all-or-none; enabled flags checked against dependencies; errors name variables,
  never values); `eldra doctor`; `/api/health/live` and `/ready` (DB, schema
  version, storage, optional-group status; no secrets).

Four separate decisions: **Directus-free** — yes, Phase 4 end state. **Alternative
databases** — no; PostgreSQL only, documented (relies on `FOR UPDATE`, JSON,
`gen_random_uuid`, column grants). **Identity** — native + generic OIDC.
**File storage** — local + S3-compatible only.

## 4. Draft one-page quick start — PROPOSAL (none of these commands exist)

> **Needs:** Docker + Compose v2, a domain/HTTPS reverse proxy (or `localhost`),
> ~2 GB RAM.
>
> ```bash
> curl -fsSLO https://<release-url>/compose.yaml     # [proposal]
> docker compose run --rm eldra setup                 # [proposal] writes .env
> docker compose up -d
> ```
>
> `setup` asks three things: **public URL**; **database** (bundled with generated
> passwords saved to `.env` and never printed, or an existing PostgreSQL 14+ admin
> URL used for migrations only and not stored for the app); **first administrator
> email**. It creates roles, applies migrations, publishes the bundled generic d20
> package and prints a one-time admin claim link (30 min).
>
> **Check:** `docker compose exec eldra eldra doctor` → *ready*, or
> `/api/health/ready`.
>
> **Optional** (edit `.env`, `docker compose up -d`; `doctor` flags incomplete
> groups): SMTP + `INVITATIONS_ENABLED` / `PASSWORD_RECOVERY_ENABLED`; OIDC;
> licensed 5e data via `ELDRA_5ETOOLS_DIR`; S3 storage.
>
> Single instance only; back up the `db` and `data` volumes.
>
> **Upgrade:** back up (`eldra backup`) → read release notes for a *not
> rollback-safe* marker → `docker compose pull && up -d` (one-shot `migrate`
> service must succeed first) → `eldra doctor`.
>
> **Rollback:** the only fully safe rollback is *restore backup + previous image*.
> Older code on a migrated database is supported only for releases not marked, and
> releases that change audience/visibility rules (e.g. the map layer stack) are
> marked — older code would expose newer private content to Players.

Compose: a one-shot `migrate` service holds `DATABASE_ADMIN_URL`; `eldra` depends on
its success and receives only `DATABASE_URL`. During Phases 1–3 a pre-configured
Directus service is included that the operator never visits (the page says so).

## 5. Phased plan with acceptance gates

| Phase | Scope | Gate |
|---|---|---|
| 0. Truth & hazards | `.env.example`; remove production defaults (fail loudly); real README; classify the unprovisioned collections; capture baseline schema from a disposable restore | A reviewer can list every required step from the repo alone |
| 1. Eldra owns provisioning | Migration runner + baseline; one app role/pool (six modules repointed); `setup`/`migrate`/`doctor`/health in the image; config validation; compose with auto-configured Directus; fold in skipped scripts + missing resource-role script | Clean-room install with zero SQL and zero Directus visits; existing-install rehearsal passes on a disposable restore |
| 2. Data access | Repositories replace REST for Eldra tables, SQL-written tables first | No `/items/` calls for migrated domains; Directus cache on no correctness path |
| 3. Identity | Native credentials, unified sessions, admin claim link; Directus login legacy | New install with no Directus users; existing users sign in; sessions survive restart |
| 4. Assets | Storage adapter, `eldra_assets`, transforms; import keeping ids | Clean-room run passes with no Directus container and no `DIRECTUS_*` required |
| 5. Contract | Remove legacy env names/old roles (opt-in command) | Deprecation period elapsed; verification passes |

## 6. Existing-install transition (never executed without authorization)

1. Read-only `eldra doctor --legacy`: legacy variable *names* set, roles present,
   schema diff vs baseline.
2. Compatibility release: new names take precedence with one boot warning per
   deprecated name; if `DATABASE_URL` is unset but the six legacy URLs are set, the
   existing per-feature pools run unchanged; cookie names, Directus login and asset
   URLs unchanged.
3. `eldra migrate --adopt` (admin URL from the shell environment for that run only);
   changes nothing if the schema differs and reports the difference.
4. Create the app role; password generated in the operator's secret store, passed by
   env var, never printed; operator sets `DATABASE_URL` in the deployment platform.
5. Verify while legacy roles still exist: Directus + OIDC login and surviving
   sessions; assets; Player vs GM map visibility incl. private layer-stack layers;
   campaign placement; invitation accept; password reset; resource spend survives
   hard refresh.
6. Contract only after a defined period: remove legacy vars, then explicit
   `eldra migrate --drop-legacy-roles`.

## 7. Proof plan

Fresh disposable host with Docker only; clean clone at a release tag; empty volumes;
only the published page; no inherited `.env`, cookies, tokens, policies or files.
Must demonstrate: setup with no SQL/Directus visit and `doctor` ready; admin claim;
World; map with base image, pin, overlay, road, label; Player sees only shared
layers; character against the bundled package; roll and rest; optional groups
against disposable services (Mailpit, Dex/Keycloak); restart persistence; upgrade
from the previous tag with real data incl. visibility; backup/restore round-trip;
negative cases with actionable errors (missing `DATABASE_URL`, half-configured SMTP,
failing migration leaves app unstarted and data intact). "Directus-free" is claimed
only when the same run passes with no Directus container. Existing-install
rehearsal uses a restored production backup in a disposable environment, only with
authorization — never production credentials.

## 8. Decisions (recommended defaults)

1. Timing: **after in-house beta, before public self-host release** (decided).
2. First public release: Directus bundled-and-invisible acceptable, or Directus-free
   required? *(open)*
3. Native passwords alongside OIDC (recommended).
4. 5etools data operator-supplied and off by default; bundled generic d20 package.
5. One app role instead of six (recommended).
6. Published images as the supported install path (recommended).
7. Single instance documented as a known limit.
