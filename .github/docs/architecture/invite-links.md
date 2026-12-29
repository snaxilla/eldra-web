# Invite links and QR joining

A GM shares a link (or shows a QR of the same URL). A Player opens it, signs in
or creates their own Account, explicitly presses **Join**, optionally chooses a
character, and lands in the World. No SMTP, no GM-created accounts.

Email invitations (`world_invitations`, `server/utils/world-invitations.ts`)
are unchanged and keep working. Invite links are a **separate, additive** pair of
collections because the email flow is per-recipient state (claim/lease/review);
a group link needs per-Account acceptance instead. Token primitives, the
`INVITATIONS_ENABLED` kill switch, the writer role and `safeRedirectTarget` are
shared, not duplicated.

## Model

| Collection | Purpose |
| --- | --- |
| `world_invite_links` | One row per link: World, optional Campaign/Party, `token_hash` (sha256, raw token never stored), `max_uses`, `accepted_count`, `status` (`active`/`revoked`), `expires_at`. |
| `world_invite_link_acceptances` | One row per **distinct Account** that joined; `acceptance_key = "<linkId>:<accountId>"` is unique. |

**Availability is separate from acceptance.** A link is open while
`status = 'active'`, unexpired and `accepted_count < max_uses`. One Account
joining adds one acceptance row and +1 to `accepted_count`; it never closes the
link for anyone else. Expiry/exhaustion are derived, never written.

## Defaults

8 distinct Accounts, 7 days, revocable. GM may choose 1 (single use) to 20 uses
and 1–30 days (server hard limits: 1–50 uses, 1–30 days). A bounded group link is
the default because a QR shown at a table needs more than one use; single use
remains available for one-to-one invites.

## Flow and guarantees

1. `GET /api/invitations/:token` — read-only preview (World, Campaign and Party
   **names only**: no roster, characters or content). Never consumes anything.
2. Signed out: **Sign in** (`/login?redirect=/invitations/<token>`, validated by
   `safeRedirectTarget`) or **Create account** (`POST /api/invitations/link/register`).
   Account creation requires a currently open link — there is no open
   registration — creates the Directus user + Eldra Account only (email **not**
   marked verified: nobody proved control of it), consumes no use and grants
   nothing. If the link fills up meanwhile the Account still exists and can sign in.
3. Signed in: explicit **Join** (`POST /api/invitations/link/join`). One Postgres
   transaction (`world-invite-link-atomic.ts`) locks the link row `FOR UPDATE`,
   re-validates revoked/expired/exhausted, issuer, World/Campaign/Party
   consistency and Account status, inserts World membership **only if missing**
   (role `player`; an existing role is never changed), inserts Campaign
   membership if needed, records the acceptance and increments the count.
   Everything or nothing.
4. Character handoff (only when the link has a Campaign): the Player's **own**
   characters are listed (`owner_account_id` = them, PC types, unplaced or already
   in that Campaign); *Join party* calls `assignCharacterPlacement` with the
   Account as actor. *Create a new character* goes to
   `/worlds/:id/characters/create-v2?returnTo=/invitations/<token>`; only
   `/invitations/...` return targets are honoured.
5. Tokens travel in request **bodies** for every state-changing call, never in
   a path.

**Bounded Account creation.** A link may provision at most
`max(2 x max_uses, 3)` Accounts (`registrations_used`, a durable counter claimed
in one conditional `UPDATE` in Postgres *before* the Directus user is created, never
refunded). Creating an Account never touches `accepted_count`, so registering
cannot consume a join. An email that already has an Account gets exactly the
same response as a new one (the caller then signs in with the password they typed,
which fails unless it is theirs), so the form is not an existence oracle; the retry
costs one slot either way. On top of that, each client address is limited to
10 registration attempts per 15 minutes (HTTP 429 + `Retry-After`).
*Honest scope:* the per-link allowance is exact across instances and restarts;
the per-client limiter is in-memory, **per process** (effective limit =
10 x instances, reset on restart) and keys on the socket peer address
(`getRequestIP` without `X-Forwarded-For`; the repo has no trusted-proxy
configuration, and a client-supplied header must not choose its own limiter key;
behind a reverse proxy all clients may share the proxy's address, which only makes
the speed bump stricter), so treat it as a speed bump, not the bound. No reusable limiter existed (login has none; the
password-reset limit is a per-account DB count).

**Post-join access.** Memberships are written through Postgres, which Directus's
response cache does not see, so a cached "no membership" could outlive a join on
any instance. Correctness therefore does not depend on which process handles the
next request, on process memory, or on clearing any cache: the authorization
membership reads (`listMembershipsForAccount`, `membershipExists`,
`getActiveCampaignMembership`, `listActiveCampaignMembershipsForAccount`) always
carry a unique-per-call clause (`uncached-read.ts`) so they reach the database.
Nothing positive is cached, so removing a membership is effective immediately as
well. No cache clear is attempted. Cost: those four reads are no longer served
from the Directus cache. Link and acceptance state reads bypass it too.
Covered by `tests/server/utils/membership-read-freshness.test.ts`.

**Resume.** An Account that already joined can reopen the link (even if revoked,
expired or full) and continue onboarding. Resume performs **no writes** and
reports the Account's *current* access, so a member a manager removed is told so
and is never silently re-added.

**Issuer authority.** At creation the caller needs `world.member.invite`
(plus `world.campaign.manage` for a Campaign target). At every join/registration
the issuer is re-checked (still an active Account holding those capabilities,
and still a World member inside the transaction). A link whose issuer lost
authority stops admitting new people; people already in are unaffected. (The
email flow has no such check; this is new policy for links.)

**Revoke ≠ remove.** *Revoke link* stops future joins only. Anyone who already
joined keeps their World/Campaign access and placements. Removing a member is
the existing Members / Campaign roster action.

## Rollout (manual; nothing here has been run in production)

Prerequisites already defined in the repo (no new production variables):
`ELDRA_INVITATIONS_DB_URL` (the existing `eldra_invitations_writer` role),
`ELDRA_CAMPAIGN_PLACEMENT_DB_URL` (character placement; see
`handoffs/2026-12-17-campaigns-and-parties-hardening.md`), and `APP_BASE_URL`
(`nuxt.config.ts` `public.appBaseUrl`; the host in every link). SMTP is **not**
needed for links. `ELDRA_RECOVERY_DB_URL` / `PASSWORD_RECOVERY_ENABLED` are
unrelated to links but are part of the existing invitation rollout gate (see
`handoffs/2026-12-14-password-recovery.md`, incl. the production `Public` Directus
policy check) — clear that gate before turning the flag on. Exact gate
(`handoffs/2026-12-14-password-recovery.md`, "Known gaps" and "If/when rollout is
approved"):

- **Browser walkthrough** of `app/pages/forgot-password.vue` and
  `app/pages/reset-password/[token].vue` (form validation, generic post-submit
  message, expired/used/blocked token states, success screen's "Sign In" link) —
  not yet done.
- **Production `Public` Directus policy has zero permission rows**: read-only
  `GET /permissions` filtered to that policy's id, with the service token. If it
  has any rows, re-run the rollout-gate check against production's actual
  configuration first.
- `ELDRA_RECOVERY_DB_URL` (the `eldra_recovery_writer` role, provisioned with
  `node scripts/directus/create-eldra-recovery-writer-role.mjs --confirm`) and
  `PASSWORD_RECOVERY_ENABLED=true` only after the two checks above are closed.
- Until both checks are done, do **not** set `PASSWORD_RECOVERY_ENABLED=true` or
  `INVITATIONS_ENABLED=true` on any real/production environment.

Order. Steps 1–3 only add things the running application does not reference, so
the **currently deployed app can keep running throughout**:

1. **Schema** (targeted; do not run all of bootstrap):
   `DIRECTUS_URL=… DIRECTUS_TOKEN=… node scripts/directus/create-world-invite-links-schema.mjs`
   Idempotent (re-running adds only missing fields; it refuses a same-named
   collection with unexpected fields). It needs `world_invitations`,
   `campaigns` etc. to exist already.
2. **Writer-role grants** (needs the other tables from step 1 and the campaigns
   schema): dry run first, then apply:
   `ELDRA_INVITATIONS_ADMIN_DB_URL=… node scripts/directus/create-invitations-writer-role.mjs`
   `ELDRA_INVITATIONS_ADMIN_DB_URL=… node scripts/directus/create-invitations-writer-role.mjs --confirm`
   If the role does not exist yet, also set `ELDRA_INVITATIONS_WRITER_PASSWORD`
   (never printed; an existing role's password is untouched).
3. **Check variables** on the deployment: `ELDRA_INVITATIONS_DB_URL`,
   `ELDRA_CAMPAIGN_PLACEMENT_DB_URL`, `APP_BASE_URL` are set.
4. **Deploy** the new application. With `INVITATIONS_ENABLED` unset it behaves as
   before (every invitation route answers 503; the only always-on changes are the
   uncached authorization membership reads and `create-v2`'s validated
   `returnTo`).
5. **Enable**: set `INVITATIONS_ENABLED=true`. **This also enables the existing
   email-invitation flow** (same flag, same routes' gate) — email invites then
   need SMTP and the recovery prerequisites above; links do not.
6. **Verify**: as GM create a link, open it in a private window, create/sign in
   with a test Account, Join, confirm the memberships, then revoke.

If the schema or grants (steps 1–2) are missing when the flag is on, link
creation/registration/joining fail with 5xx/503 rather than partially working.

### Rollback

Set `INVITATIONS_ENABLED` off (or redeploy the previous build). That stops
**future** invitation operations (email and link): previews, creating, registering,
joining and revoking all answer 503. It does **not** undo anything that already
happened: Accounts created through links, World/Campaign memberships granted by
joins and Party placements stay exactly as they are and are managed through the
normal Members / Campaign roster / placement tools. The new collections and grants
are additive and harmless to leave in place; to remove them, revoke the added
grants from `eldra_invitations_writer` and drop the two collections in Directus.

## Known limitations

- The raw link is shown once (only its hash is stored); a lost link is revoked
  and replaced.
- Accounts created through a link have an **unverified** email, so they are not
  eligible for the "Forgot password?" flow (that requires a verified email).
  Until a verification step exists, a Player who forgets their password has **no
  self-service recovery**. There is no GM/admin password-reset feature or route in
  the app, and no documented manual procedure (the recovery handoff documents only
  clearing `reset_blocked_reason`, not resetting a password). An operator would have
  to set the password on the Directus user directly; that path is untested here.
  Adding email verification/recovery for link Accounts is deliberately out of scope.
- Registered-but-never-joined Accounts are ordinary Accounts with no memberships.
- The per-client limiter is per process (see above).
