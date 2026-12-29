import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Canonical entry point for Directus provisioning.
//
// This does NOT reimplement schema logic -- it runs the existing,
// independently-executable schema scripts in order, exactly as
// `pnpm run directus:create-*` already does, so each one keeps working
// standalone. Each script is already idempotent (ensureCollection /
// ensureField check-before-create), so running this repeatedly -- e.g.
// on every deploy -- is safe.
//
// Adding a new schema script means adding its filename to this list,
// nothing else.
const SCRIPTS = [
  'create-character-sheet-schema.mjs',
  'create-inventory-transfer-schema.mjs',
  'create-entity-relationship-schema.mjs',
  'create-scene-layer-objects-schema.mjs',
  'create-rules-packages-schema.mjs',
  'create-world-rules-config-schema.mjs',
  'create-world-memberships-schema.mjs',
  'create-content-packs-schema.mjs',
  'create-world-content-pack-bindings-schema.mjs',
  'create-roll-events-schema.mjs',
  'create-world-presentation-settings-schema.mjs',
  'create-eldra-accounts-schema.mjs',
  'create-eldra-sessions-schema.mjs',
  'create-world-invitations-schema.mjs',
  'create-world-invite-links-schema.mjs',
  'create-character-ownership-schema.mjs',
  'create-media-world-scope-schema.mjs',
  'create-media-folders-schema.mjs',
  'create-content-workspaces-schema.mjs',
  'alter-world-content-pack-bindings-binding-modes.mjs',
  'alter-content-workspaces-revision-counters.mjs',
  'alter-world-page-presentations-background-source.mjs',
  'alter-worlds-banner-image.mjs',
  'alter-maps-visibility.mjs',
  'alter-map-pins-visibility.mjs',
  'alter-maps-pin-default-visibility.mjs',
  'alter-maps-scale.mjs',
  'alter-map-pins-audience.mjs',
  'alter-map-pins-reveal-linked.mjs',
  'add-eldra-accounts-recovery-fields.mjs',
  'create-eldra-local-sessions-schema.mjs',
  'create-password-reset-tokens-schema.mjs',
  'create-world-map-pin-settings-schema.mjs',
  'alter-map-pins-artwork-adjustment.mjs',
  'create-campaigns-schema.mjs',
  'create-map-layer-stack-schema.mjs',
  'create-chat-schema.mjs',
  'create-map-tokens-schema.mjs',
  'alter-map-tokens-enemy-health.mjs',
  'create-encounter-revisions-schema.mjs'
]

const scriptsDir = path.dirname(fileURLToPath(import.meta.url))

function runScript(filename) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(scriptsDir, filename)

    console.log(`\n--- Running ${filename} ---`)

    const child = spawn(process.execPath, [scriptPath], {
      stdio: 'inherit',
      env: process.env
    })

    child.on('error', reject)

    child.on('exit', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`${filename} exited with code ${code}`))
      }
    })
  })
}

async function bootstrap() {
  for (const filename of SCRIPTS) {
    await runScript(filename)
  }

  console.log('\nDirectus schema bootstrap complete.')
}

bootstrap().catch((error) => {
  console.error(`\nDirectus schema bootstrap failed: ${error?.message || error}`)
  process.exit(1)
})
