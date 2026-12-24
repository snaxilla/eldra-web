// Regression: left-click selection on map objects silently stopped working
// because the page bound the renderer's select events with an inline call:
//
//   @select-pin="unlessMeasuring(selectPin)"
//
// Vue compiles an inline expression that is not a bare handler into
// `$event => unlessMeasuring(selectPin)`: the guard was BUILT on every click and
// never CALLED, so selectPin never ran for pins, tokens, labels, overlays or
// roads. The compiled output is what matters, so compile the real template.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compileTemplate, parse } from '@vue/compiler-sfc'

const FILE = 'app/pages/worlds/[id]/index.vue'
const SELECT_EVENTS = ['select-pin', 'select-road', 'select-label', 'select-overlay', 'select-token']

describe('World Map page: object selection bindings', () => {
  const { descriptor } = parse(readFileSync(FILE, 'utf8'), { filename: FILE })
  const source = descriptor.template!.content

  it('binds every select event to a handler by name (or a real function), never to a call that returns one', () => {
    for (const event of SELECT_EVENTS) {
      const match = source.match(new RegExp(`@${event}="([^"]*)"`))
      expect(match, `${event} must be bound`).not.toBeNull()
      const handler = match![1]!.trim()
      // a bare identifier / member path, or an arrow function expression
      expect(handler, `${event}="${handler}"`).toMatch(/^([A-Za-z_$][\w$.]*|\(.*\)\s*=>.*|\$event\s*=>.*)$/)
      expect(handler, `${event} must not be a call expression`).not.toMatch(/^[A-Za-z_$][\w$.]*\(/)
    }
  })

  it('the compiled render function passes the select handlers through, not a wrapper that drops the call', () => {
    const { code, errors } = compileTemplate({ source, filename: FILE, id: 'sel', compilerOptions: { prefixIdentifiers: true, inline: false, bindingMetadata: undefined } })
    expect(errors).toEqual([])
    for (const event of SELECT_EVENTS) {
      const prop = 'onSelect' + event.split('-')[1]!.replace(/^./, (c) => c.toUpperCase())
      const line = code.split('\n').find((l) => l.includes(prop))
      expect(line, `${prop} must be present in the compiled render`).toBeDefined()
      // A handler that is just a call is compiled to `$event => (call(...))`, which the check above forbids at source level;
      // here, make sure no compiled select handler wraps a function-returning call.
      expect(line).not.toMatch(/\$event\s*=>\s*\(?\s*_?ctx\.unlessMeasuring/)
    }
  })
})
