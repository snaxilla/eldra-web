# V2 character grants and trading

V2 characters (made by the current creator) have an entity plus `block_instances`
(`inventory`, `currency`) and no `character_sheets` row. The legacy grant and
transfer services key on sheet rows; V2 is served by the explicit V2 side of the
same workflows. Legacy characters are unchanged.

## Where things live
- `app/lib/characters/holdings.ts` — pure receive/take/spend rules; currency
  denominations come from the ruleset (`currencyDenominationsForSystem`), no conversions.
- `server/utils/character-holdings-atomic.ts` — ONE Postgres transaction per operation
  (`ELDRA_RESOURCE_DB_URL`, advisory locks in sorted order): holdings blocks AND the
  ledger row commit together. Change signals fire after COMMIT; an unknown COMMIT outcome
  is reported (503), never guessed, and signals still fire so sheets refetch.
- `server/utils/character-v2-holdings.ts` — model resolution, grants, offer/accept/decline/cancel.
- Routes: `admin/grants.get|post`, `entities/:id/sheet/inventory-transfers.get|post` dispatch by model.

## Ledger representation
Existing `character_sheet_inventory_transfers`. V2 rows: `ledger_model = 'v2'`, character
**entity** ids, `source_sheet_id`/`target_sheet_id` null. Rows without `ledger_model` are legacy
and are never read as V2. `operation_key` (unique) is the durable identity of a grant/offer
(`grant:<target>:<requestId>`, `offer:<source>:<requestId>`); accept/decline/cancel are
identified by the offer id + status and are idempotent. V2 <-> legacy trades are refused.

## Pre-deployment order (manual; nothing runs automatically)
1. Deploy the schema first, then the app:
   `node scripts/directus/extend-inventory-transfer-ledger-v2.mjs`
   (DIRECTUS_URL + schema-capable token; adds `ledger_model`, unique `operation_key`, relaxes
   `target_sheet_id` NOT NULL; idempotent; existing rows untouched).
2. `node scripts/directus/grant-resource-writer-ledger-access.mjs` (dry run), then `--confirm`
   with `ELDRA_RESOURCE_ADMIN_DB_URL` (or `DIRECTUS_ADMIN_DB_URL`): grants `eldra_resource_writer`
   SELECT/INSERT/UPDATE on the ledger table and USAGE/SELECT on its id sequence. No DELETE.
3. Deploy the application. Requires `ELDRA_RESOURCE_DB_URL` (already required by assembly).
Until 1 and 2 are done, V2 grants/trades/inventory saves fail closed with an error; legacy is unaffected.

## Rollback compatibility
Schema changes are additive/relaxing and are never reverted: the previous app version ignores
`ledger_model`/`operation_key`, its legacy queries filter by sheet id (null never matches), and it
always writes `target_sheet_id`. V2 ledger rows already written stay in the table; the old
version simply does not serve V2 grants/trades (as before this feature). The extra role grant is harmless.

## Known limitation: Game Admin transfers list
`admin/transfers.get.ts` reads the ledger through Directus REST. V2 rows are written with raw
SQL, which does not purge Directus's response cache, so if Directus caching is enabled the list
can lag by the cache TTL. Balances, sheets and the V2 transfer lists read Postgres and are not affected.

## Tests
`tests/integration/character-holdings.integration.test.ts` (run as the restricted role; needs
`ELDRA_RESOURCE_DB_URL` and `ELDRA_TEST_ADMIN_DB_URL` on a disposable database with the real DDL),
`tests/lib/characters/holdings.test.ts`, `tests/lib/eldra/map-context-menu.test.ts`.
