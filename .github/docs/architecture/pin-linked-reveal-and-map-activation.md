# Player map navigation, pin linked-content reveal, and Bring Players to Map

Three related pieces, all reusing existing audience mechanisms. No new permission model.

## 1. "Open Map does nothing" — confirmed causes

Traced pin payload → linked map → button → selection → map list → artwork. Reproduced with separate GM and Player
browsers against the code as it stood before this change (disposable stack):

| # | Cause | Effect for a Player |
|---|---|---|
| 1 | **The floating Chat launcher (z-60, default bottom-right) sat on top of the context drawer (z-30)**, exactly over the drawer's right-hand action button. | The click on **Open Map** landed on Chat (`elementFromPoint` at the button's centre was the Chat button). Nothing navigated. |
| 2 | `loadLinkedMapPreview` had **no authorization at all**. | A pin offered **Open Map** and leaked the title/slug/artwork of a GM-only map. The link pointed at `?map=<slug>`; the Player's own (correctly filtered) map list did not contain it, so `activeMap` silently fell back to the default map. Result: the URL changed, the same map stayed. |
| 3 | The destination URL needed a **slug**; a map without one fell back to a button whose handler returned silently. | A visible map with an empty slug: button present, click did nothing. |

Not causes (checked): the pin's association, map audience/membership of an authorized map, artwork authorization
(an authorized Player's `/api/assets/…` loads 200/304), and stale data (the list is re-read once on a miss).

### What changed
- `server/utils/map-pins.ts` — the linked-map preview is produced only for a viewer who could read that map
  (`mayReadRecord`: same World, membership, map visibility). Otherwise the pin carries `linkedMapRestricted: true` and
  **no id, title, slug or artwork**. A link to another World's map is treated the same way and cannot be created
  (`assertLinkedMapInWorld`; a dangling link to a deleted map is left alone so the pin stays editable).
- Drawer stacks above the Chat launcher (`z-[61]`; floating windows remain at 70+).
- Maps are addressable by slug **or id**; `?map=` matches either.
- A requested map missing from the viewer's own authorized list is re-read once, then explained
  (`map-unavailable` alert with **Go back** / **Dismiss**) instead of silently showing the default map.
- A restricted link shows "This pin links to a map that hasn't been shared with you yet." and no Open Map button.
- Saving a pin whose link the editor's viewer cannot read **leaves the stored link alone** (it would otherwise have been
  cleared, because the restricted link arrives as `null`).

## 2. Reveal linked map and article with this pin

Per-pin setting **"Reveal linked map and article with this pin"** (`map_pins.reveal_linked_content`).

- **ON:** a GM *Visible to Players* on the pin first shows exactly which **direct** targets will change (the one linked
  map, the one linked article) and what each currently is; nothing is sent until confirmed. Then the pin, the map and the
  article are revealed.
- **OFF:** only the pin.
- Direct associations only. Never recursive: not child articles/relations, not the map's layers, tokens or pins.
  GM-only article sections (restricted blocks) and private map layers/objects are untouched: only the whole-article
  audience (`article_override.data.audience`, merged — markdown/theme/sidebar preserved) and `maps.visibility` change.
- Each target is authorized, World-checked and verified **independently**: Owner/GM only (the bar every existing
  visibility control uses), target must be in the pin's World, and the result is re-read. A Worldbuilder or Player cannot
  disclose anything through a pin, cannot change the setting (403), and cannot preview the targets.
- Honest reporting: per target `revealed | already-visible | blocked | failed`, plus `linkedComplete`. If any target is
  still private the UI says so, refreshes authoritative state, and a retry finishes only what is left. Repeating Reveal is
  safe (every write is an idempotent "set to visible").
- Hiding a pin never hides its linked content (another pin or workflow may depend on it).
- Individual map and article audience controls are unchanged.
- Only the whole-World reveal triggers linked reveal. "Specific Players" and "GM only" never touch linked content.

### Transition (existing pins)
`reveal_linked_content` is **NULL for every existing pin and reads as OFF**: no existing pin acquires new disclosure
behavior until a GM turns it on. **New pins are created with it ON**, shown as an On/Off chip in the editor (only an
Owner/GM can start a pin with it off). The app tolerates the column not existing yet (list reads use `*`; creation retries
without the field), so the app does not crash if it runs ahead of the schema. That tolerance is a safety net, not a supported mode: **the schema
step is required for this feature's rollout.** Without the column the toggle cannot be saved, and a pin created while the
column is missing is stored without the setting (it reads as pin-only), contradicting the "new pins default ON" behavior.
Deploy order is schema first.

### Provisioning (not run in production)
`node scripts/directus/alter-map-pins-reveal-linked.mjs` — additive, idempotent, registered in `bootstrap.mjs`.

## 3. Show to Players (encounters)

Server behaviour was already correct (verified): publishing updates the authorized Player view and does **not** depend on
which map the GM or the Player has open. What was missing was Player-side discoverability — `useEncounterTracker.onSignal`
ignored every signal while the roster was closed.

Now: the Player's tracker re-reads the cheap list on `encounters` signals (and once on arrival) even with the roster
closed and shows a **non-navigating notice** ("The GM showed you an encounter: <public title> — Open"). The Actions menu
already carries an Encounter entry for everyone. The GM gets explicit confirmation after Show/Hide. Distinguished:
published visibility (encounter), map access (never implied by publishing), roster open (client), displayed encounter
(client selection).

## 4. Bring Players to Map

GM action from the Play **Actions** menu ("Bring Players to Map…") and from a published encounter's roster. Opens a
dialog: destination map, audience (**All Players**, a **Campaign**, or a **Party**, from existing memberships), the
resolved recipient list, an "also open the encounter roster" option (only for a published encounter).

- **Not an authorization path.** Recipients are `player`-role members matching the audience; GMs/Owners/others are never
  included. The map's read rule is applied to **each** recipient when the GM asks and **again at delivery**. If anyone
  intended cannot open the map the server answers 409 `recipients-lack-access` naming only *who*, and the dialog offers the
  existing map-visibility reveal (or "send only to those who can open it"). Nothing about the map or encounter is sent to a
  recipient who cannot open it.
- **Transport:** the existing World SSE stream, one new targeted event `map-activation`. No new stream, nothing persisted,
  nothing replayed: a reconnecting or offline client does not receive it (offline Players simply open the published
  map/encounter when they return).
- **Delivery checks (per connection):** current membership (removed → `access-lost`), not a manager, access to the map now,
  encounter viewable now, and each activation id at most once per connection.
- **Dedup/expiry:** the GM's `requestId` makes a retry return the first result without moving anyone again; the client
  also remembers handled ids for the session; the event carries `ttlMs` (60 s) and `ageMs`, and the client compares only
  elapsed durations so clock skew cannot revive an expired command (`app/lib/eldra/map-activation.ts`).
- **Anywhere in the World.** The Player-side handler is mounted once by the World workspace layout
  (`WorldActivationHost` → `useWorldActivation`), so a Player on a character sheet, an article, a list page or another
  map is reached — not only on the World Map page. It listens on the **same** World stream: the stream is owned by a shared,
  reference-counted registry (`app/lib/eldra/world-stream-registry.ts`) so the layout's handler and the map page's live
  updates share ONE `EventSource` per World per tab (a listener that joins an open connection is told to catch up once).
  Moving is a router navigation to `/worlds/:id?map=<key>`; an attached encounter travels as `?encounter=<id>`, which the
  map page consumes (opens the roster, then removes the parameter). A viewer in a different World, or not a recipient,
  receives nothing: the server delivers per World connection, and the client also ignores any other World's id.
- **Unsaved work:** nothing moves if the Player has an editor open, an authoring gesture in progress, an unsaved article or
  header draft, an unsaved note draft, a half-made character, or text typed in a focused field. Pages that own a draft
  register a guard (`useWorkInProgressGuard`, `app/lib/eldra/work-in-progress.ts`): the map editors, the article page, the
  entity editor, the character creator and the sheet's notes panel. The Player gets **"GM opened a map — Go now"**
  (Dismiss available). Otherwise they are switched with a brief notice. (Sheet notes autosave on blur, so a note that
  has been saved is no longer "unsaved"; Players have no article editor in this product, so the article guard is exercised
  by the same mechanism through the unit tests rather than a Player browser run.)
- Character tokens and placements are never touched.

## Limitations
- The SSE bus and the request-dedup memory are in-process (single instance), like the rest of the bus.
- "Work in progress" detection covers the guards listed above plus a focused text field; a draft held by a page that has
  not registered a guard (for example a legacy sheet field that is not focused) is not detected.
- A Player who is on a page with **no** World workspace layout, or has no open tab, is not moved (nothing is queued).
- A pin whose own article record is set private (`entities.visibility`) is reported as "blocked" — change it from the
  article; the pin never overrides a record-level restriction.
- When a Player is on the bare World URL (default map, no `?map=`), an activation to that same map still navigates to the
  explicit `?map=` URL and shows the notice (the layout cannot know which map the page defaulted to).

## Rollout (exact order)
1. **Schema first, required:** `node scripts/directus/alter-map-pins-reveal-linked.mjs` against the real `DIRECTUS_URL` /
   `DIRECTUS_TOKEN` (additive, idempotent; or `scripts/directus/bootstrap.mjs`). It adds one nullable boolean,
   `map_pins.reveal_linked_content`. No other schema, role, env var or service permission is required.
2. Verify the column exists (the pin editor's "Reveal linked map and article with this pin" toggle must survive Save + reload).
3. Deploy the application.
4. Verify: a Player can open a linked map that is Visible to Players; a pin linked to a private map shows the
   "hasn't been shared" message; a new pin shows the setting On; "Bring Players to Map" from the map and from an encounter
   moves a connected Player, including one on a character sheet.

## Rollback — what it does and does not undo
- **Code:** older code runs fine with the additive column present (it ignores `reveal_linked_content` and the
  `map-activation` event). Do not drop the column; it is not needed to roll back.
- **Permissions already changed are NOT undone.** Every "Reveal" that ran with the setting on made the pin, and its direct
  map and article, visible to the World (`maps.visibility = 'world'`, the article's audience set to the World). Rolling the
  application back does not hide them again. If a reveal must be reverted, an Owner/GM has to hide each map/article/pin
  again by hand (the individual audience controls still exist), and anything a Player already saw cannot be un-seen.
- Existing pins stay pin-only after rollout until a GM turns the toggle On, so the exposure is limited to reveals GMs
  confirmed after the rollout.
