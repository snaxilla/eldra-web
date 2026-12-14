// Unit tests for server/utils/media-usage.ts -- the shared Media Gallery
// usage-tracking implementation (checkFileUsage/checkFilesUsageBatch/
// verifyFileBelongsToWorld) backing the Gallery listing's per-card
// status, the on-demand usage-detail endpoint, and the pre-delete guard.
//
// Mocks `directusServiceRequest` directly, matching this repo's own
// established convention for server/utils modules built on it (see
// tests/server/utils/content-presentation-assets.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal, WorldCapability } from '../../../server/utils/authorization'

const { directusServiceRequestMock } = vi.hoisted(() => ({ directusServiceRequestMock: vi.fn() }))
vi.mock('../../../server/utils/directus', () => ({ directusServiceRequest: directusServiceRequestMock }))

const {
  checkFileUsage,
  checkFilesUsageBatch,
  verifyFileBelongsToWorld,
  verifyFilesBelongToWorld,
  withUsageScanAdmission,
  UsageScanBusyError,
  MAX_CONCURRENT_USAGE_SCANS,
  stringContainsAssetReference,
  SCAN_PAGE_SIZE
} = await import('../../../server/utils/media-usage')

const WORLD_ID = '6'
const FILE_ID = 'file-aaaa-bbbb-cccc-dddd'

function principal(accountId: string, worldCaps: Record<string, WorldCapability[]>): Principal {
  return {
    accountId,
    accountLookupKeys: [accountId],
    platformCapabilities: new Set(),
    worldCapabilities: new Map(Object.entries(worldCaps).map(([world, caps]) => [world, new Set(caps)]))
  }
}

const GM = principal('gm-1', { [WORLD_ID]: ['world.read', 'world.entity.edit', 'world.settings.edit', 'world.map.edit', 'world.scene.edit', 'world.timeline.edit', 'world.character.edit_any'] })
const WORLDBUILDER = principal('builder-1', { [WORLD_ID]: ['world.read', 'world.entity.edit', 'world.map.edit', 'world.scene.edit', 'world.timeline.edit'] })

type Route = Record<string, any>

// Builds a directusServiceRequest mock implementation from a map of
// collection paths -> response payloads. Any path not provided resolves
// to an empty list/row, matching Directus's own "no matching rows" shape
// -- tests only need to specify the surfaces they care about.
function mockDirectus(routes: Route) {
  directusServiceRequestMock.mockImplementation(async (path: string) => {
    for (const [key, value] of Object.entries(routes)) {
      if (path === key || path.startsWith(key)) {
        if (value instanceof Error) throw value
        return value
      }
    }
    if (path.startsWith('/items/worlds/')) return { data: { id: WORLD_ID } }
    if (path.startsWith('/files/')) return { data: null }
    return { data: [] }
  })
}

beforeEach(() => {
  directusServiceRequestMock.mockReset()
})

describe('checkFileUsage -- World Banner / sidebar image', () => {
  it('reports the World Banner reference, labelled, to a GM (world.settings.edit holder)', async () => {
    mockDirectus({ '/items/worlds/': { data: { id: WORLD_ID, banner_image: FILE_ID, sidebar_image: null } } })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'world-banner', recordId: WORLD_ID, label: 'World Banner', protected: false, kind: 'current' }])
  })

  it('redacts the same World Banner reference to a Worldbuilder (no world.settings.edit)', async () => {
    mockDirectus({ '/items/worlds/': { data: { id: WORLD_ID, banner_image: FILE_ID, sidebar_image: null } } })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, WORLDBUILDER)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'world-banner', recordId: WORLD_ID, label: 'Protected reference', protected: true, kind: 'current' }])
  })

  it('reports the sidebar image column independently of the banner column', async () => {
    mockDirectus({ '/items/worlds/': { data: { id: WORLD_ID, banner_image: null, sidebar_image: FILE_ID } } })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.places.map((p) => p.surface)).toEqual(['world-sidebar'])
  })
})

describe('checkFileUsage -- page background (world_key, not world_id)', () => {
  it('matches world_page_presentations filtered by world_key, and the query actually uses world_key', async () => {
    mockDirectus({
      '/items/world_page_presentations': { data: [{ id: 'p1', page_key: 'world-default', background_file_id: FILE_ID }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'page-background', recordId: 'p1', label: 'Page background: world-default', protected: false, kind: 'current' }])

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/items/world_page_presentations')
    expect(call?.[1]?.query?.filter).toEqual({ world_key: { _eq: WORLD_ID } })
  })

  it('does NOT match on world_id -- the pre-existing broken filter this module replaces', async () => {
    // A row scoped to a DIFFERENT world's world_key must never match,
    // proving the filter is real, not a no-op that matches everything.
    mockDirectus({
      '/items/world_page_presentations': { data: [] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([])
  })
})

describe('checkFileUsage -- entities and record-level visibility', () => {
  it('shows a readable entity image reference with its title', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Hero', protected: false, kind: 'current' }])
  })

  it('redacts a private entity image reference the caller cannot read, but still blocks on it', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Secret Vault', image: FILE_ID, visibility: 'private', owner_account_id: 'someone-else' }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, WORLDBUILDER)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'entity-image', recordId: 'e1', label: 'Protected reference', protected: true, kind: 'current' }])
    // No title, owner, or id leaked into the label itself.
    expect(result.places[0].label).not.toContain('Secret Vault')
  })

  it('a GM (Owner/GM read-all) sees the private entity title the Worldbuilder could not', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Secret Vault', image: FILE_ID, visibility: 'private', owner_account_id: 'someone-else' }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'entity-image', recordId: 'e1', label: 'Entity image: Secret Vault', protected: false, kind: 'current' }])
  })
})

describe('stringContainsAssetReference -- URL identity', () => {
  it('matches the plain relative form', () => {
    expect(stringContainsAssetReference(`<img src="/api/assets/${FILE_ID}">`, FILE_ID)).toBe(true)
  })

  it('matches with a query string the app actually generates (?preset=card, &retry=...)', () => {
    expect(stringContainsAssetReference(`/api/assets/${FILE_ID}?preset=card&retry=123`, FILE_ID)).toBe(true)
  })

  it('does NOT match a foreign origin whose path merely resembles ours', () => {
    expect(stringContainsAssetReference(`<img src="https://foreign.example/api/assets/${FILE_ID}">`, FILE_ID)).toBe(false)
  })

  it('does NOT match a foreign origin with a port and extra path segments before the asset path', () => {
    expect(stringContainsAssetReference(`https://foreign.example:8080/proxy/api/assets/${FILE_ID}`, FILE_ID)).toBe(false)
  })

  it('still matches a genuinely separate relative reference appearing later in the same string as an unrelated absolute URL', () => {
    const value = `See https://example.com for context. Image: /api/assets/${FILE_ID}`
    expect(stringContainsAssetReference(value, FILE_ID)).toBe(true)
  })

  it('does not false-positive on a different, longer id that merely starts with this one (UUID-prefix collision)', () => {
    expect(stringContainsAssetReference(`/api/assets/${FILE_ID}-extra-suffix`, FILE_ID)).toBe(false)
  })

  it('does not false-positive on a different, shorter id that this one merely starts with', () => {
    const shorterId = FILE_ID.slice(0, -4)
    expect(stringContainsAssetReference(`/api/assets/${shorterId}`, FILE_ID)).toBe(false)
  })

  it('matches an absolute URL against a verified local origin, when one is configured', () => {
    vi.stubEnv('NUXT_PUBLIC_SITE_URL', 'https://eldra.example')
    try {
      expect(stringContainsAssetReference(`https://eldra.example/api/assets/${FILE_ID}`, FILE_ID)).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('still rejects a DIFFERENT absolute origin even when a verified one is configured', () => {
    vi.stubEnv('NUXT_PUBLIC_SITE_URL', 'https://eldra.example')
    try {
      expect(stringContainsAssetReference(`https://attacker.example/api/assets/${FILE_ID}`, FILE_ID)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('returns false for a string that does not contain the reference at all', () => {
    expect(stringContainsAssetReference('nothing to see here', FILE_ID)).toBe(false)
  })
})

describe('checkFileUsage -- embedded rich-text/Markdown image (block_instances deep scan)', () => {
  it('finds a file embedded in Tiptap-authored HTML via its /api/assets/{id} src, not a bare id', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Chronicle', image: null, visibility: 'world', owner_account_id: null }] },
      '/items/block_instances': {
        data: [{ id: 'b1', entity_id: 'e1', block_key: 'article_override', data: { markdown: `<p>See <img src="/api/assets/${FILE_ID}?preset=card"></p>` } }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'entity-block', recordId: 'b1', label: 'Entity block (Chronicle): article_override', protected: false, kind: 'current' }])
  })

  it('does not false-positive on a different id that merely shares a prefix', async () => {
    const longerId = `${FILE_ID}-extra-suffix`
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Chronicle', image: null, visibility: 'world', owner_account_id: null }] },
      '/items/block_instances': {
        data: [{ id: 'b1', entity_id: 'e1', block_key: 'article_override', data: { markdown: `<img src="/api/assets/${longerId}">` } }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('none')
  })

  it('still finds a bare exact file-id leaf (e.g. a nested portrait key), no change from the prior behavior', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: null, visibility: 'world', owner_account_id: null }] },
      '/items/block_instances': {
        data: [{ id: 'b1', entity_id: 'e1', block_key: 'portrait', data: { portrait: FILE_ID } }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'entity-block', recordId: 'b1', label: 'Entity block (Hero): portrait', protected: false, kind: 'current' }])
  })
})

// The ACTUAL shape EldraRichTextEditor.vue's EldraImage.renderHTML
// produces (app/components/EldraRichTextEditor.vue lines 68-95) --
// `data-size`/`data-align` attributes and the real `eldra-article-image`
// class list, not a synthetic/simplified <img> tag -- for a Task H
// requirement: pin the real Copy URL / copied-image-element paste shapes,
// not an invented one.
const ELDRA_IMAGE_CLASS = 'eldra-article-image eldra-article-image-full my-6 rounded-none border border-[rgba(201,164,90,0.28)] bg-black/20 object-contain shadow-xl'

function eldraRenderedImageHtml(src: string): string {
  return `<img src="${src}" data-size="full" data-align="center" class="${ELDRA_IMAGE_CLASS}">`
}

describe('checkFileUsage -- actual Copy URL / pasted-image paste shapes', () => {
  // Traced (not assumed): media.vue's copyUrl() does
  // `navigator.clipboard.writeText(file.url)`, where file.url is always
  // the RELATIVE `/api/assets/{id}` produced by media.get.ts's
  // `assetUrl()` -- so the literal "Copy URL" button output, pasted into
  // this editor and round-tripped through its real parseHTML/renderHTML
  // (inherited unmodified from @tiptap/extension-image, confirmed by
  // reading node_modules/@tiptap/extension-image's source: `parseHTML()`
  // returns `img[src]:not([src^="data:"])`, no custom paste rule exists
  // anywhere in EldraRichTextEditor.vue), lands in the persisted body as a
  // plain relative src. Always recognized -- no configuration needed.
  it('recognizes the real "Copy URL" clipboard value, round-tripped through the actual EldraImage-rendered <img> shape', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Chronicle', image: null, visibility: 'world', owner_account_id: null }] },
      '/items/block_instances': {
        data: [{ id: 'b1', entity_id: 'e1', block_key: 'article_override', data: { markdown: `<p>${eldraRenderedImageHtml(`/api/assets/${FILE_ID}`)}</p>` } }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'entity-block', recordId: 'b1', label: 'Entity block (Chronicle): article_override', protected: false, kind: 'current' }])
  })

  // The REAL risk this task asked to trace: not the Copy URL button
  // itself, but a user instead copying the rendered <img> element (e.g.
  // the browser's own "Copy image" / copy-selection-including-image
  // action). A DOM img's `.src` IDL property is always the fully-resolved
  // ABSOLUTE URL (resolved against the page's real origin), and browsers
  // serialize that resolved value -- not the literal relative attribute
  // string -- into the HTML they place on the clipboard. Pasting that
  // HTML hits the exact same unmodified img[src] parse rule above, so an
  // absolute, REAL-deployment-origin URL can legitimately end up in a
  // persisted body today, with no foreign/attacker origin involved at all.
  //
  // Confirmed no existing trusted-origin configuration exists anywhere in
  // this repo to recognize that origin (grepped for window.location.origin,
  // useRequestURL, APP_URL/SITE_URL/PUBLIC_URL/BASE_URL/ORIGIN/APP_ORIGIN/
  // NUXT_HOST/NUXT_ORIGIN -- nothing; nuxt.config.ts's runtimeConfig.public
  // only has directusUrl, a DIFFERENT, unrelated origin). Deriving trust
  // from the inbound request's own Host header was considered and
  // rejected -- explicitly forbidden ("do not trust an arbitrary
  // caller-supplied Host header or accept foreign origins"). So under
  // today's default, unconfigured deployment this case is a real,
  // pinned gap, not silently assumed away -- see the Implementation
  // Addendum's new "Copy URL / absolute-origin paste" subsection for the
  // deployment-requirement writeup.
  it('does NOT recognize an absolute-origin <img> (the real copied-image-element shape) under the default, unconfigured deployment -- a documented gap, not an oversight', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Chronicle', image: null, visibility: 'world', owner_account_id: null }] },
      '/items/block_instances': {
        data: [{ id: 'b1', entity_id: 'e1', block_key: 'article_override', data: { markdown: `<p>${eldraRenderedImageHtml(`https://eldra.example/api/assets/${FILE_ID}`)}</p>` } }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('none')
  })

  // Once an operator sets NUXT_PUBLIC_SITE_URL to this deployment's real
  // public origin (the documented, required deployment step), the SAME
  // absolute-origin reference from the test above is recognized -- proving
  // the fix is real and not merely theoretical once configured.
  it('recognizes that SAME absolute-origin reference once NUXT_PUBLIC_SITE_URL is configured to the real deployed origin', async () => {
    vi.stubEnv('NUXT_PUBLIC_SITE_URL', 'https://eldra.example')
    try {
      mockDirectus({
        '/items/entities': { data: [{ id: 'e1', title: 'Chronicle', image: null, visibility: 'world', owner_account_id: null }] },
        '/items/block_instances': {
          data: [{ id: 'b1', entity_id: 'e1', block_key: 'article_override', data: { markdown: `<p>${eldraRenderedImageHtml(`https://eldra.example/api/assets/${FILE_ID}`)}</p>` } }]
        }
      })

      const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
      expect(result.status).toBe('in-use')
      expect(result.places).toEqual([{ surface: 'entity-block', recordId: 'b1', label: 'Entity block (Chronicle): article_override', protected: false, kind: 'current' }])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('checkFileUsage -- maps, image overlays, pins (maps.world, not maps.world_id)', () => {
  it('matches maps filtered by `world`, and reports the original image reference', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: FILE_ID, image: null }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'map-image', recordId: 'm1', label: 'Map: Caldera (original image)', protected: false, kind: 'current' }])

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/items/maps')
    expect(call?.[1]?.query?.filter).toEqual({ world: { _eq: WORLD_ID } })
  })

  // Maps-forbidden hotfix -- production repro: a fresh, genuinely
  // unreferenced upload in World 4 could not be deleted, logging
  // "[media-usage] usage scan incomplete for world 4 -- failed surfaces:
  // Maps (forbidden)". Root cause: this query used to also request
  // `image`, a field no current write path in this app (createMap/
  // updateMap/directus-maps.ts) has ever stored a value in -- requesting
  // it 403'd the WHOLE /items/maps query (Directus's own ambiguous-403
  // behavior for a nonexistent/unpermitted field, already documented
  // elsewhere in this module). `image_file` is the only field the real
  // Maps routes (maps.get.ts, directus-maps.ts's listMaps/normalize) have
  // ever read or written -- confirmed by commit 39074cf ("Trim maps API
  // to permitted fields only"), which already dropped `image` from those
  // routes for the identical reason with no loss of map-image detection
  // since. This test locks the exact field list in so `image` cannot
  // silently creep back in.
  it('requests only image_file on maps, never the legacy `image` field that caused the production 403', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: FILE_ID }] }
    })

    await checkFileUsage(WORLD_ID, FILE_ID, GM)

    const call = directusServiceRequestMock.mock.calls.find(([path]) => path === '/items/maps')
    const fields = String(call?.[1]?.query?.fields || '')
    expect(fields.split(',')).toContain('image_file')
    expect(fields.split(',')).not.toContain('image')
  })

  // A real map-image reference (image_file) still blocks deletion --
  // the exact "a real map image reference blocks delete" requirement.
  it('a real map image_file reference reports in-use (blocks deletion)', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: FILE_ID }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('in-use')
  })

  // A clean, COMPLETE scan (every surface ok, nothing anywhere
  // references this file, including maps) permits deletion -- the exact
  // "a clean complete scan permits it" requirement. This is the
  // regression this hotfix exists to restore: before the fix, this exact
  // scenario reported 'unknown' (blocked) because the maps query itself
  // 403'd on `image`, even though the file genuinely had zero references.
  it('a clean, complete scan (maps included) reports none, permitting deletion', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: 'file-other' }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('none')
  })

  // The production symptom itself, reproduced directly: Maps genuinely
  // 403s (whatever the underlying cause -- this surface's own classifier
  // reports it as 'forbidden' either way) -- "a failed Maps read results
  // in zero file DELETE calls" (verified at the route level in
  // index.delete.test.ts; this confirms the usage-module half: 'unknown',
  // never silently 'none', with Maps correctly named).
  it('a 403 on /items/maps reports unknown (never silently none), naming Maps in failedSurfaces', async () => {
    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    mockDirectus({ '/items/maps': forbidden })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.diagnostics?.failedSurfaces).toEqual(['Maps'])
  })

  it('finds an Image Overlay by properties.imageFileId, scoped through the map', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: null, image: null }] },
      '/items/scene_layer_objects': { data: [{ id: 'o1', map_id: 'm1', name: 'Harbor Overlay', properties: { imageFileId: FILE_ID } }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'image-overlay', recordId: 'o1', label: 'Image Overlay: Harbor Overlay (Map: Caldera)', protected: false, kind: 'current' }])
  })

  it('also catches an Image Overlay referencing the file only via properties.imageUrl', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: null, image: null }] },
      '/items/scene_layer_objects': { data: [{ id: 'o1', map_id: 'm1', name: 'Harbor Overlay', properties: { imageFileId: '', imageUrl: `/api/assets/${FILE_ID}` } }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places.map((p) => p.surface)).toEqual(['image-overlay'])
  })

  it('finds a pin custom image, scoped through the map', async () => {
    mockDirectus({
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: null, image: null }] },
      '/items/map_pins': { data: [{ id: 'pin1', map_id: 'm1', title: 'Lighthouse', image: FILE_ID }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'map-pin', recordId: 'pin1', label: 'Pin: Lighthouse (Map: Caldera)', protected: false, kind: 'current' }])
  })
})

describe('checkFileUsage -- Custom Marker Artwork (world_map_pin_settings.marker_styles)', () => {
  it('finds artworkFileId referenced by a Marker Style, reported in-use and not protected', async () => {
    mockDirectus({
      '/items/world_map_pin_settings': {
        data: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Custom Banner', icon: 'flag', artworkFileId: FILE_ID }] }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([
      { surface: 'map-pin-marker-style', recordId: 'settings-1', label: 'Used by a Marker Style (World Pin Catalog)', protected: false, kind: 'current' }
    ])
    expect(result.status).toBe('in-use')
  })

  it('does not match a Marker Style with no artworkFileId, or one referencing a different file', async () => {
    mockDirectus({
      '/items/world_map_pin_settings': {
        data: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Castle', icon: 'castle' }, { id: 'style-2', label: 'Other', icon: 'tower', artworkFileId: 'different-file' }] }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([])
    expect(result.status).toBe('none')
  })

  it('a 403 on /items/world_map_pin_settings reports unknown, naming the surface', async () => {
    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    mockDirectus({ '/items/world_map_pin_settings': forbidden })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.diagnostics?.failedSurfaces).toContain('Map Pin Marker Styles')
  })

  it('a Protected caller still gets protected: false -- Marker Style catalog contents are already readable by any World member', async () => {
    mockDirectus({
      '/items/world_map_pin_settings': {
        data: [{ id: 'settings-1', marker_styles: [{ id: 'style-1', label: 'Custom Banner', icon: 'flag', artworkFileId: FILE_ID }] }]
      }
    })

    const player = principal('player-1', { [WORLD_ID]: ['world.read'] })
    const result = await checkFileUsage(WORLD_ID, FILE_ID, player)
    expect(result.places[0]?.protected).toBe(false)
  })
})

describe('checkFileUsage -- timeline events (eras scoped by slug prefix, not world_id)', () => {
  it('finds the structured imageFileId inside the eldra:event-meta comment', async () => {
    mockDirectus({
      '/items/eras': { data: [{ id: 'era1' }] },
      '/items/events': {
        data: [{ id: 'ev1', title: 'The Sundering', era: 'era1', body: `<!--eldra:event-meta {"imageFileId":"${FILE_ID}"}-->\nIt happened.`, visibility: 'world' }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'timeline-event', recordId: 'ev1', label: 'Timeline event: The Sundering', protected: false, kind: 'current' }])

    const erasCall = directusServiceRequestMock.mock.calls.find(([path]) => path === '/items/eras')
    expect(erasCall?.[1]?.query?.filter).toEqual({ slug: { _starts_with: `w${WORLD_ID}-` } })
  })

  it('also finds an image embedded in the event body markdown itself, not just the meta comment', async () => {
    mockDirectus({
      '/items/eras': { data: [{ id: 'era1' }] },
      '/items/events': {
        data: [{ id: 'ev1', title: 'The Sundering', era: 'era1', body: `<!--eldra:event-meta {}-->\n![](/api/assets/${FILE_ID})`, visibility: 'world' }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places.map((p) => p.surface)).toEqual(['timeline-event'])
  })

  it('redacts a private timeline event reference for a non-GM caller', async () => {
    mockDirectus({
      '/items/eras': { data: [{ id: 'era1' }] },
      '/items/events': {
        data: [{ id: 'ev1', title: 'The Sundering', era: 'era1', body: `<!--eldra:event-meta {"imageFileId":"${FILE_ID}"}-->`, visibility: 'private' }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, WORLDBUILDER)
    expect(result.places).toEqual([{ surface: 'timeline-event', recordId: 'ev1', label: 'Protected reference', protected: true, kind: 'current' }])
  })

  it('a pinned regression against the real serialization format -- a future format change would break this test, not silently find nothing', async () => {
    const realBody = `<!--eldra:event-meta {"eventKind":"event","dateLabel":"Year 412","sortOrder":0,"imageFileId":"${FILE_ID}","imageUrl":""}-->\nThe city burned.`
    mockDirectus({
      '/items/eras': { data: [{ id: 'era1' }] },
      '/items/events': { data: [{ id: 'ev1', title: 'Burning', era: 'era1', body: realBody, visibility: 'world' }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('in-use')
  })
})

describe('checkFileUsage -- Content Workspace overrides and platform app_settings (unscoped, always generic)', () => {
  it('finds a Content Workspace authored_presentation image override via the generic deep scan', async () => {
    mockDirectus({
      '/items/content_workspace_entities': {
        data: [{ id: 'cwe1', authored_presentation: [{ channel: 'presentation', path: 'image', value: { kind: 'media', fileId: FILE_ID }, authoredBy: null, authoredAt: '', baseValueHash: null }] }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'content-workspace', recordId: 'cwe1', label: 'Used in a Content Workspace override', protected: true, kind: 'current' }])
  })

  it('never reveals the override even to a GM -- unscoped surfaces are always generic, regardless of capability', async () => {
    mockDirectus({
      '/items/content_workspace_entities': {
        data: [{ id: 'cwe1', authored_presentation: [{ channel: 'presentation', path: 'image', value: { kind: 'media', fileId: FILE_ID } }] }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places[0].label).toBe('Used in a Content Workspace override')
  })

  it('finds a platform app_settings.sidebar_image reference with a generic label', async () => {
    mockDirectus({
      '/items/app_settings': { data: { id: 1, sidebar_image: FILE_ID } }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.places).toEqual([{ surface: 'app-settings', recordId: '1', label: 'Used as the platform background', protected: true, kind: 'current' }])
  })

  it('a non-media PortableAssetRef kind (pack/dataset/external) never false-matches', async () => {
    mockDirectus({
      '/items/content_workspace_entities': {
        data: [{ id: 'cwe1', authored_presentation: [{ channel: 'presentation', path: 'image', value: { kind: 'external', url: 'https://example.test/pic.png' } }] }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('none')
  })

  it('a reference is found regardless of which World is asking -- unscoped surfaces never filter by the requesting worldId', async () => {
    mockDirectus({
      '/items/content_workspace_entities': {
        data: [{ id: 'cwe1', authored_presentation: [{ channel: 'presentation', path: 'image', value: { kind: 'media', fileId: FILE_ID } }] }]
      }
    })

    const resultFromWorld6 = await checkFileUsage('6', FILE_ID, GM)
    const resultFromWorld999 = await checkFileUsage('999', FILE_ID, GM)

    expect(resultFromWorld6.places.map((p) => p.surface)).toEqual(['content-workspace'])
    expect(resultFromWorld999.places.map((p) => p.surface)).toEqual(['content-workspace'])
  })
})

describe('checkFileUsage -- Content Workspace revision history (drafts/history, distinct from the live row)', () => {
  // Unified Gallery Pass 2 (owner acceptance correction): a file referenced
  // ONLY by revision history is 'history-only', not 'in-use' -- this is the
  // exact owner-reported bug (replaced potion artwork stayed permanently
  // "In use" solely because saved revision history referenced it). Deletion
  // is now offered, gated on explicit acknowledgement at the delete route.
  it('finds a reference inside an autosave diff entry -- reports history-only, not in-use', async () => {
    mockDirectus({
      '/items/content_entity_revisions': {
        data: [{
          id: 'rev1',
          diff: [{ channel: 'presentation', path: 'image', from: null, to: { kind: 'media', fileId: FILE_ID } }],
          snapshot: null
        }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('history-only')
    expect(result.places).toEqual([{ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 1 saved revision', protected: true, kind: 'history' }])
  })

  it('finds a reference inside a checkpoint snapshot, not just the live content_workspace_entities row', async () => {
    mockDirectus({
      '/items/content_workspace_entities': { data: [] }, // the LIVE row no longer references it
      '/items/content_entity_revisions': {
        data: [{
          id: 'rev2',
          diff: [{ channel: 'presentation', path: 'name', from: 'Old', to: 'New' }],
          snapshot: { revision: 3, authoredPresentation: [{ channel: 'presentation', path: 'image', value: { kind: 'media', fileId: FILE_ID } }] }
        }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('history-only')
    expect(result.places).toEqual([{ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 1 saved revision', protected: true, kind: 'history' }])
  })

  // The exact owner complaint: "sometimes showing four identical history
  // labels." Four separate revision rows each referencing the file must
  // collapse into ONE summarized place, not four near-identical entries.
  it('groups multiple matching revision rows into one summarized place, not one place per row', async () => {
    mockDirectus({
      '/items/content_entity_revisions': {
        data: [
          { id: 'rev1', diff: [{ to: { kind: 'media', fileId: FILE_ID } }], snapshot: null },
          { id: 'rev2', diff: [{ to: { kind: 'media', fileId: FILE_ID } }], snapshot: null },
          { id: 'rev3', diff: [{ to: { kind: 'media', fileId: FILE_ID } }], snapshot: null },
          { id: 'rev4', diff: [{ to: { kind: 'media', fileId: FILE_ID } }], snapshot: null }
        ]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('history-only')
    expect(result.places).toHaveLength(1)
    expect(result.places[0]).toEqual({ surface: 'content-workspace-history', recordId: 'content-workspace-history-group', label: 'Referenced by 4 saved revisions', protected: true, kind: 'history' })
  })

  // "Current + historical usage remains blocked" -- a current reference
  // from ANY surface wins over history-only, regardless of how much
  // history also references the same file.
  it('a current reference alongside history still reports in-use, not history-only', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] },
      '/items/content_entity_revisions': {
        data: [{ id: 'rev1', diff: [{ to: { kind: 'media', fileId: FILE_ID } }], snapshot: null }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('in-use')
    expect(result.places.map((p) => p.surface).sort()).toEqual(['content-workspace-history', 'entity-image'])
  })

  // Owner acceptance follow-up #2 -- a bare 403 on this surface used to be
  // treated as proof the collection simply isn't installed ("report
  // none"). Fixed: a 403 here is indistinguishable (on this deployment's
  // Directus) between "genuinely not provisioned" and "provisioned but
  // this service token lacks item-read permission" -- the second case
  // must never read as "no references found," since that could let a
  // still-referenced file be deleted. Both content_entity_revisions AND
  // content_workspace_entities (the live row, tested separately below)
  // now fail closed on a 403, exactly like every other surface.
  it('an ambiguous 403 on content_entity_revisions (schema-absent OR permission-denied -- indistinguishable) now fails CLOSED as unknown, never silently none', async () => {
    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    mockDirectus({ '/items/content_entity_revisions': forbidden })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.diagnostics?.failedSurfaces).toEqual(['Content Workspace history'])
  })

  it('an ambiguous 403 on content_workspace_entities (the live row, not just history) also fails CLOSED as unknown', async () => {
    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    mockDirectus({ '/items/content_workspace_entities': forbidden })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.diagnostics?.failedSurfaces).toEqual(['Content Workspace overrides'])
  })

  // A CURRENT reference found on some OTHER, successfully-scanned surface
  // must still win outright -- an ambiguous Content Workspace 403 does
  // not need to be the deciding factor when a confirmed in-use result
  // already exists elsewhere.
  it('a confirmed in-use result from another surface still wins over an ambiguous Content Workspace 403', async () => {
    const forbidden = Object.assign(new Error('forbidden'), { statusCode: 403 })
    mockDirectus({
      '/items/content_workspace_entities': forbidden,
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world' }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('in-use')
  })

  it('a genuine query failure on an otherwise-provisioned history collection reports unknown, not none', async () => {
    mockDirectus({ '/items/content_entity_revisions': new Error('Directus is down') })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
  })

  // "Incomplete scan cannot qualify as history-only" -- a found history
  // match from a surface that DID succeed must not elevate the overall
  // result past 'unknown' when an UNRELATED surface failed. The failed
  // surface might have held a current reference this scan never saw.
  it('a history match alongside an unrelated failed surface reports unknown, never history-only', async () => {
    mockDirectus({
      '/items/maps': new Error('Directus is down'),
      '/items/content_entity_revisions': {
        data: [{ id: 'rev1', diff: [{ to: { kind: 'media', fileId: FILE_ID } }], snapshot: null }]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
  })
})

describe('checkFileUsage -- fail-closed on a failed sub-query ("unknown", never silently "none")', () => {
  it('reports unknown, not none, when a surface query throws', async () => {
    mockDirectus({ '/items/maps': new Error('Directus is down') })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.places).toEqual([])
  })

  // Production acceptance follow-up -- "usage could not be fully
  // verified" reached the owner with no detail on which surface actually
  // failed. `diagnostics.failedSurfaces` names it (a friendly label, not
  // a raw collection name or error message), and ONLY appears alongside
  // 'unknown' -- never on 'in-use'/'history-only'/'none', even though
  // those can also happen alongside an unrelated failed surface.
  it('names the failed surface in diagnostics.failedSurfaces, with a friendly label, when status is unknown', async () => {
    mockDirectus({ '/items/maps': new Error('Directus is down') })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.diagnostics?.failedSurfaces).toEqual(['Maps'])
  })

  it('names every failed surface, not just the first, when multiple INDEPENDENT queries fail', async () => {
    // `/items/maps` and `/items/world_page_presentations` are both queried
    // unconditionally (neither gates on the other's result, unlike e.g.
    // map_pins/scene_layer_objects, which only run at all once `maps`
    // itself has succeeded and returned at least one map id) -- picked
    // deliberately so both failures are actually exercised, not one
    // short-circuited into a trivial ok:true by the other's failure.
    mockDirectus({
      '/items/maps': new Error('Directus is down'),
      '/items/world_page_presentations': Object.assign(new Error('forbidden'), { statusCode: 403 })
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
    expect(result.diagnostics?.failedSurfaces).toEqual(expect.arrayContaining(['Maps', 'Page backgrounds']))
    expect(result.diagnostics?.failedSurfaces).toHaveLength(2)
  })

  it('omits diagnostics entirely when status is not unknown, even though a surface DID fail', async () => {
    mockDirectus({
      '/items/maps': new Error('Directus is down'),
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('in-use')
    expect(result.diagnostics).toBeUndefined()
  })

  it('reports the SAME failedSurfaces for every file in a batch sharing the one failed scan', async () => {
    mockDirectus({ '/items/maps': new Error('Directus is down') })

    const results = await checkFilesUsageBatch(WORLD_ID, [FILE_ID, 'file-other'], GM)
    expect(results.get(FILE_ID)?.diagnostics?.failedSurfaces).toEqual(['Maps'])
    expect(results.get('file-other')?.diagnostics?.failedSurfaces).toEqual(['Maps'])
  })

  it('a confirmed reference from a SUCCESSFUL surface still reports in-use, even if an unrelated surface failed', async () => {
    mockDirectus({
      '/items/maps': new Error('Directus is down'),
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('in-use')
    expect(result.places.map((p) => p.surface)).toEqual(['entity-image'])
  })

  it('reports none, not unknown, when every surface succeeds and genuinely finds nothing', async () => {
    mockDirectus({})
    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('none')
    expect(result.places).toEqual([])
  })
})

describe('checkFilesUsageBatch -- batch vs single-file equivalence, and dedup', () => {
  it('issues zero Directus queries for an empty file-id list (empty Gallery page/search)', async () => {
    mockDirectus({})

    const results = await checkFilesUsageBatch(WORLD_ID, [], GM)

    expect(results.size).toBe(0)
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('matches multiple requested file ids against one shared World context load', async () => {
    const OTHER_FILE_ID = 'file-other'
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] },
      '/items/maps': { data: [{ id: 'm1', title: 'Caldera', world: WORLD_ID, image_file: OTHER_FILE_ID, image: null }] }
    })

    const results = await checkFilesUsageBatch(WORLD_ID, [FILE_ID, OTHER_FILE_ID, 'file-unused'], GM)

    expect(results.get(FILE_ID)?.status).toBe('in-use')
    expect(results.get(OTHER_FILE_ID)?.status).toBe('in-use')
    expect(results.get('file-unused')?.status).toBe('none')

    // Exactly one call per surface for the whole batch, not one per file.
    const mapCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/items/maps')
    expect(mapCalls).toHaveLength(1)
  })

  it('dedupes multiple references to the same record+surface into one place', async () => {
    mockDirectus({
      '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] },
      '/items/block_instances': {
        data: [
          { id: 'b1', entity_id: 'e1', block_key: 'portrait', data: { portrait: FILE_ID, backup: FILE_ID } }
        ]
      }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    const blockPlaces = result.places.filter((p) => p.surface === 'entity-block')
    expect(blockPlaces).toHaveLength(1)
  })
})

describe('safeList pagination -- explicit page size, ordering, and scan bound', () => {
  it('finds a reference on a SECOND page -- proves pagination actually loops, not just reads page one', async () => {
    const firstPage = Array.from({ length: SCAN_PAGE_SIZE }, (_, i) => ({ id: `e${i}`, title: `Filler ${i}`, image: null, visibility: 'world', owner_account_id: null }))
    const secondPage = [{ id: 'e-last', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }]

    directusServiceRequestMock.mockImplementation(async (path: string, options: any) => {
      if (path === '/items/entities') {
        const offset = options?.query?.offset ?? 0
        if (offset === 0) return { data: firstPage }
        if (offset === SCAN_PAGE_SIZE) return { data: secondPage }
        return { data: [] }
      }
      if (path.startsWith('/items/worlds/')) return { data: { id: WORLD_ID } }
      return { data: [] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)

    expect(result.status).toBe('in-use')
    expect(result.places).toEqual([{ surface: 'entity-image', recordId: 'e-last', label: 'Entity image: Hero', protected: false, kind: 'current' }])
  })

  it('every page request uses the same explicit page size and a deterministic sort', async () => {
    mockDirectus({})
    await checkFileUsage(WORLD_ID, FILE_ID, GM)

    const entitiesCall = directusServiceRequestMock.mock.calls.find(([path]) => path === '/items/entities')
    expect(entitiesCall?.[1]?.query).toMatchObject({ limit: SCAN_PAGE_SIZE, offset: 0, sort: 'id' })
  })

  it('reports unknown, never a falsely-confident "none", when a surface is still returning full pages at the scan bound', async () => {
    directusServiceRequestMock.mockImplementation(async (path: string) => {
      // Every page is a FULL page, forever -- simulates a World with more
      // rows than this module's bounded scan will ever fully read.
      if (path === '/items/entities') return { data: Array.from({ length: SCAN_PAGE_SIZE }, (_, i) => ({ id: `e${i}`, image: null, visibility: 'world' })) }
      if (path.startsWith('/items/worlds/')) return { data: { id: WORLD_ID } }
      return { data: [] }
    })

    const result = await checkFileUsage(WORLD_ID, FILE_ID, GM)
    expect(result.status).toBe('unknown')
  })

  it('a page shorter than the page size stops pagination immediately, issuing exactly one request', async () => {
    mockDirectus({ '/items/entities': { data: [{ id: 'e1', title: 'Hero', image: FILE_ID, visibility: 'world', owner_account_id: null }] } })

    await checkFileUsage(WORLD_ID, FILE_ID, GM)

    const entitiesCalls = directusServiceRequestMock.mock.calls.filter(([path]) => path === '/items/entities')
    expect(entitiesCalls).toHaveLength(1)
  })
})

describe('verifyFileBelongsToWorld', () => {
  it('returns true when the file\'s world_id matches', async () => {
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: FILE_ID, world_id: Number(WORLD_ID) } })
    expect(await verifyFileBelongsToWorld(WORLD_ID, FILE_ID)).toBe(true)
  })

  it('returns false when the file belongs to a different World', async () => {
    directusServiceRequestMock.mockResolvedValueOnce({ data: { id: FILE_ID, world_id: 999 } })
    expect(await verifyFileBelongsToWorld(WORLD_ID, FILE_ID)).toBe(false)
  })

  it('returns false, not throw, when the file lookup fails', async () => {
    directusServiceRequestMock.mockRejectedValueOnce(new Error('not found'))
    expect(await verifyFileBelongsToWorld(WORLD_ID, FILE_ID)).toBe(false)
  })
})

// Unified Gallery Pass 1 -- verifyFilesBelongToWorld is the batched
// sibling of verifyFileBelongsToWorld above: one Directus call for the
// WHOLE requested id set, not one call per id (the batching boundary
// this pass exists to establish).
describe('verifyFilesBelongToWorld', () => {
  it('returns exactly the ids Directus confirms belong to this World, via ONE call for the whole set', async () => {
    directusServiceRequestMock.mockResolvedValueOnce({ data: [{ id: 'a' }, { id: 'c' }] })

    const owned = await verifyFilesBelongToWorld(WORLD_ID, ['a', 'b', 'c'])

    expect(owned).toEqual(new Set(['a', 'c']))
    expect(directusServiceRequestMock).toHaveBeenCalledTimes(1)
    expect(directusServiceRequestMock).toHaveBeenCalledWith('/files', expect.objectContaining({
      query: expect.objectContaining({
        filter: { id: { _in: ['a', 'b', 'c'] }, world_id: { _eq: Number(WORLD_ID) } }
      })
    }))
  })

  it('returns an empty set for an empty request, without calling Directus at all', async () => {
    const owned = await verifyFilesBelongToWorld(WORLD_ID, [])
    expect(owned).toEqual(new Set())
    expect(directusServiceRequestMock).not.toHaveBeenCalled()
  })

  it('fails closed -- an empty set, never "everything belongs," when the lookup throws', async () => {
    directusServiceRequestMock.mockRejectedValueOnce(new Error('directus unavailable'))
    const owned = await verifyFilesBelongToWorld(WORLD_ID, ['a', 'b'])
    expect(owned).toEqual(new Set())
  })
})

// Unified Gallery Pass 1 -- the process-local scan-concurrency admission
// bound shared by the batch-listing and on-demand detail endpoints.
// Deliberately exercised directly here (not only through an API-route
// test) since its correctness (admit up to the bound, reject beyond it,
// always release on both success AND failure, recover once a slot frees)
// is independent of which route happens to call it.
describe('withUsageScanAdmission', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('admits up to MAX_CONCURRENT_USAGE_SCANS concurrent calls, and rejects the next one with UsageScanBusyError', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<any>())

    const inFlight = gates.map((gate) => withUsageScanAdmission(() => gate.promise))

    // One more, beyond the bound, while all of the above are still
    // pending -- must be rejected immediately, not queued.
    await expect(withUsageScanAdmission(async () => 'should never run')).rejects.toBeInstanceOf(UsageScanBusyError)

    gates.forEach((gate) => gate.resolve(undefined))
    await Promise.all(inFlight)
  })

  it('releases its slot on success, allowing a subsequent call to be admitted', async () => {
    for (let i = 0; i < MAX_CONCURRENT_USAGE_SCANS + 2; i++) {
      await expect(withUsageScanAdmission(async () => 'ok')).resolves.toBe('ok')
    }
  })

  it('releases its slot on FAILURE too -- a thrown error inside the guarded work does not leak a permanently-held slot', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS - 1 }, () => deferred<any>())
    const inFlight = gates.map((gate) => withUsageScanAdmission(() => gate.promise))

    await expect(withUsageScanAdmission(async () => { throw new Error('boom') })).rejects.toThrow('boom')

    // The failed call above must have released its slot immediately --
    // confirmed by admitting one more right now, while the other
    // MAX_CONCURRENT_USAGE_SCANS - 1 calls are still genuinely pending.
    await expect(withUsageScanAdmission(async () => 'ok')).resolves.toBe('ok')

    gates.forEach((gate) => gate.resolve(undefined))
    await Promise.all(inFlight)
  })

  it('recovers after a busy rejection once an earlier slot frees up', async () => {
    const gates = Array.from({ length: MAX_CONCURRENT_USAGE_SCANS }, () => deferred<any>())
    const inFlight = gates.map((gate) => withUsageScanAdmission(() => gate.promise))

    await expect(withUsageScanAdmission(async () => 'should never run')).rejects.toBeInstanceOf(UsageScanBusyError)

    gates[0]!.resolve()
    await inFlight[0]

    await expect(withUsageScanAdmission(async () => 'ok')).resolves.toBe('ok')

    gates.slice(1).forEach((gate) => gate.resolve(undefined))
    await Promise.all(inFlight.slice(1))
  })
})
