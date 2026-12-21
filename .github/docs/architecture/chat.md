# World Chat (first pass)

Plain-text, persistent chat inside a World. Product model in
`app/lib/eldra/chat.ts`; access rules in `server/utils/chat-access.ts`;
storage behind `server/utils/chat-store.ts` (the public API does not expose
the storage engine).

## Conversations and audiences

| Kind | Key | Who may list, read, send, mark read and receive nudges |
|---|---|---|
| Table | `table:<campaignId>` | current Campaign members and the World's Owner/GMs |
| Party | `party:<partyId>` | current owners of PCs actively placed in the Party, plus invitees |
| Private | `direct:<worldId>:<a>:<b>` | those two Accounts, while both belong to the World (not observers) |

- Conversations are not stored. The audience is computed from live
  memberships, ownership and placements on every request and every delivery.
- **Audiences are Eldra Account ids.** Membership, ownership and invitation
  rows written before Accounts carry a Directus user id; chat translates every
  one through its identity link, not only the caller's. A private conversation
  also reads messages saved under a participant's legacy id. An id that names
  no Account cannot be offered or messaged.
- Party owner-participants are derived. An owner-participant may invite a
  Campaign member or a World Owner/GM; only invitees are stored. Invitees
  lose access if they lose that standing or the Party has no owner left.
- **Invitations are stored until withdrawn.** They survive the inviter (or any
  one owner) leaving the Party. While they grant nothing because the invitee
  left the Campaign or World, owner-participants still see them ("invited, no
  access") and can remove them; one left in place applies again if the invitee
  regains standing. With no owner-participant left the whole conversation is
  closed, and invitations apply again when an owner returns.
- Removal: any owner-participant, or the guest themselves (Party chat, "N in
  chat", Remove; `DELETE .../chat/guests`).
- Owner/GM role alone grants no Party or private access. Platform Admin with
  no World membership has no access. Chat participation never implies control
  of a character.
- **History:** whoever is currently authorized reads the whole history,
  including messages from before they joined. Losing eligibility removes
  history and live access; regaining it restores both. There are no
  per-message historical-membership rules.
- Archived Campaigns and Parties are hidden; their messages are kept.
- Secrecy is from other Eldra users only, not from the server operator or a
  database or Directus administrator.

## Collapsed button

It can be dragged by mouse or touch; a press that barely moves opens Chat.
Its position is remembered per Account and World, separately from the window's,
and is kept on screen. "Reset Chat button position" in the window header
returns it to the corner. The sheet rail's embedded Chat has no floating button.

## Delivery

- Sends are idempotent per (sender, conversation, client message id).
- `GET .../chat/stream` sends content-free nudges to the audience computed at
  delivery time; content is only ever read through the authorized routes.
  Streams close after five minutes so the session is re-authenticated.
- Clients also re-read on reconnect, tab focus and every 30 seconds. A lost
  membership or placement sends no nudge, so already-displayed content is
  cleared by that re-read: within about 30 seconds on a visible page.
- A dropped stream is retried by the browser; one closed by a non-200 answer
  is reopened by the client (2 to 30 second backoff).
- **Single server instance only**, like the Roll and Map streams. With more
  than one, nudges are missed until the 30-second re-read.

## Rollout

1. Run the schema step **before** deploying the application:
   `DIRECTUS_URL=... DIRECTUS_TOKEN=... node scripts/directus/create-chat-schema.mjs`
   (also part of `bootstrap.mjs`). Additive: `eldra_chat_messages`,
   `eldra_chat_reads`, `eldra_chat_party_guests`, with activity/revision
   logging off.
2. No new database role, connection URL or environment variable. No Directus
   permissions are created for any other role.
3. An administrator service token needs no permission changes. A
   non-administrator one needs: messages create/read; reads
   create/read/update; party guests create/read/delete.
4. Party chat depends on the existing Campaign placement configuration
   (`ELDRA_CAMPAIGN_PLACEMENT_DB_URL`). Without it Party chats are not listed.
5. Rollback: deploy the previous application; leave the collections. Messages,
   read markers and invitations return on redeploy. Unsent drafts stay in the
   browser's `localStorage`, and the previous application does not clear them
   on sign-out.
6. Deploying the legacy-id fix can discard an unsent draft. A browser holding a
   private conversation under a legacy-id key (for example a Player's draft to
   the Admin, typed before the deploy) drops that conversation and its draft.
   Sent messages are unaffected.

## Verification record (first pass)

Run against a disposable Directus with a production build and separate users.

- **Reconnect (browser, 17/17):** the receiving page stayed visible, with no
  focus event, navigation or reload. Network drop and proxy 502 recovered
  with the 30-second re-read disabled; polling fallback was checked separately
  with the stream blocked. Missed messages arrived once each, in order.
- **Unread (browser):** unread counts matched the server after reconnect. A
  message seen on screen just before leaving Chat could stay unread; this was
  reproduced with a delayed conversation list, fixed, and re-run.
- **Also:** API end to end 77/77, Chat UI 49/49, V2 sheet with a populated
  character, and access removal on an idle page 19/19.

Admin private messages and the movable button (follow-up):

- **Cause:** an Admin whose World membership was stored under their Directus
  user id was unknown to Players under their Account id, and the reverse.
- **Browser:** Admin and two Players both ways, live, after navigation and
  reload, and after a dropped connection; third accounts refused (26/26).
- **Button:** mouse and emulated touch, viewport limits, persistence, reset,
  keyboard, map not panned (33 checks). Not tested: physical devices, or
  dragging over a map with movable objects.

**Automated-test gaps:** the repository tests cover the chat model and server
rules only. Nothing automated covers `useWorldChat` (stream reopening, read
reporting, clearing lost content) or the chat components, and the browser
scripts above are not committed. Not tested: a real unreliable network, the
production proxy, more than one server instance, or real phones.

## Not in this pass

Attachments, reactions, typing indicators, editing, deletion, search, push
notifications, multiple windows, rate limiting, and cleanup of messages when a
World is removed outside the application.
