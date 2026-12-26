import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Area templates carry their own ownership/visibility rules, so the generic
// layer-object routes must never create, change, delete or list them.
const dir = 'server/api/worlds/[id]/maps/[mapId]/layer-objects'
const read = (file: string) => readFileSync(`${dir}/${file}`, 'utf8')

describe('generic layer-object routes and area templates', () => {
  for (const file of ['index.post.ts', '[objectId].patch.ts', '[objectId].delete.ts']) {
    it(`${file} refuses area templates`, () => {
      const src = read(file)
      expect(src).toMatch(/area-template/)
      expect(src).toMatch(/area-templates route/)
    })
  }
  it('index.get.ts filters area templates out of the listing', () => {
    expect(read('index.get.ts')).toMatch(/area-template/)
  })
})
