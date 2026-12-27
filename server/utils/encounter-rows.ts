// Precise shapes for the few Directus responses the encounter modules read.
// Directus rows are loosely typed at this boundary (see CLAUDE.md), so every
// field is `unknown` and is coerced where it is used -- never `any`.
export type DxRow = Record<string, unknown>
export type DxList = { data?: DxRow[] | null } | null | undefined
export type DxOne = { data?: DxRow | null } | null | undefined

export function rowsOf(res: DxList): DxRow[] {
  return Array.isArray(res?.data) ? res!.data! : []
}

export function rowOf(res: DxOne): DxRow | null {
  const data = res?.data
  return data && typeof data === 'object' && !Array.isArray(data) ? data : null
}

export function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
