// World navigation destinations -- the one list both the desktop workspace
// sidebar (WorldWorkspaceSidebar.vue) and the phone navigation
// (WorldMobileNav.vue) render, so the two can never disagree about what a
// viewer may reach. Extracted unchanged from WorldWorkspaceSidebar.vue; the
// gating reasons for Game Admin / Media Gallery / Importer are documented
// there, beside the inputs that feed them.
//
// This only decides which links to show. Every destination still enforces
// its own access rule.

export type WorldNavItem = {
  label: string
  icon: string
  to: string
}

export type WorldNavFacts = {
  // Eldra platform admin (what middleware/admin.ts checks for Game Admin).
  isPlatformAdmin: boolean
  // The Principal's capabilities in THIS World (server-computed).
  capabilities: readonly string[]
}

export function worldNavItems(worldId: string, facts: WorldNavFacts): WorldNavItem[] {
  const has = (capability: string) => facts.capabilities.includes(capability)
  const base = `/worlds/${worldId}`
  return [
    { label: 'World Map', icon: 'i-lucide-map', to: base },
    // No World Overview page exists (there never was a worlds/[id]/overview
    // route); the entry that pointed there was a dead link and is gone.
    ...(facts.isPlatformAdmin ? [{ label: 'Game Admin', icon: 'i-lucide-crown', to: `${base}/admin` }] : []),
    { label: 'Characters', icon: 'i-lucide-users', to: `${base}/characters` },
    { label: 'Campaigns', icon: 'i-lucide-swords', to: `${base}/campaigns` },
    { label: 'Locations', icon: 'i-lucide-map-pin', to: `${base}/locations` },
    { label: 'Spells', icon: 'i-lucide-sparkles', to: `${base}/spells` },
    { label: 'Species', icon: 'i-lucide-dna', to: `${base}/species` },
    { label: 'Items', icon: 'i-lucide-package', to: `${base}/items` },
    { label: 'Enemies', icon: 'i-lucide-skull', to: `${base}/enemies` },
    { label: 'Classes', icon: 'i-lucide-shield', to: `${base}/classes` },
    { label: 'Feats', icon: 'i-lucide-badge-plus', to: `${base}/feats` },
    { label: 'Maps', icon: 'i-lucide-map', to: `${base}/maps` },
    { label: 'Timelines', icon: 'i-lucide-git-commit-horizontal', to: `${base}/timelines` },
    ...(has('world.entity.edit') ? [{ label: 'Media Gallery', icon: 'i-lucide-images', to: `${base}/media` }] : []),
    ...(has('world.content.bind_pack') ? [{ label: 'Importer', icon: 'i-lucide-download', to: `${base}/importer` }] : [])
  ]
}
