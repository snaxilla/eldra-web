import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Regression guard for the Move tool + pins. Pin, label and road markers
// decide whether they are draggable at RENDER time (`props.moveMode &&
// canDragObject(...)`). Switching to Move used to re-render only overlays, so
// pins stayed non-draggable until something else (a click, a refresh) made
// them render again. The browser proof is a pin that drags immediately after
// the Move tool is chosen; this keeps the cause from regressing.
describe('Move tool re-renders the markers whose draggability depends on it', () => {
  const renderer = readFileSync(new URL('../../../app/components/world/WorldMapLeaflet.client.vue', import.meta.url), 'utf8')

  it('the draggability decision is made while rendering', () => {
    expect(renderer).toMatch(/props\.moveMode && canDragObject\(null, \{ locked: pin\.layerLocked \}\)/)
    expect(renderer).toMatch(/props\.moveMode && canDragObject\(labelObject/)
    expect(renderer).toMatch(/props\.moveMode && canDragObject\(roadObject/)
  })

  it('a moveMode change re-renders pins, labels and roads', () => {
    const watcher = renderer.match(/\(\) => props\.moveMode,\s*\([^)]*\) => \{([\s\S]*?)\n {2}\}\n\)/)
    expect(watcher, 'a watcher on props.moveMode').not.toBeNull()
    expect(watcher![1]).toContain('renderPins()')
    expect(watcher![1]).toContain('renderLabels()')
    expect(watcher![1]).toContain('renderRoads()')
  })
})
