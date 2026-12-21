import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  clampChatWindowRect,
  directConversationKey,
  editDraft,
  highestViewedSeq,
  mergeChatMessages,
  normalizeChatBody,
  parseConversationKey,
  type ChatMessage
} from '../../../app/lib/eldra/chat'

const message = (id: string, seq: number): ChatMessage => ({ id, seq, conversation: 'table:c', senderAccountId: 'a', senderName: 'A', body: id, sentAt: '' })

describe('conversation keys', () => {
  it('gives a private conversation one canonical key for either sender', () => {
    expect(directConversationKey('5', 'b', 'a')).toBe(directConversationKey('5', 'a', 'b'))
    expect(parseConversationKey('direct:5:a:b')).toEqual({ kind: 'direct', worldId: '5', accountIds: ['a', 'b'] })
  })

  it('rejects anything that is not canonical', () => {
    for (const key of ['direct:5:b:a', 'direct:5:a:a', 'direct:5:a', 'table:', 'table:a:b', 'other:a', 'table:a b', 7]) {
      expect(parseConversationKey(key)).toBeNull()
    }
  })
})

describe('messages and drafts', () => {
  it('merges by id in sequence order', () => {
    const merged = mergeChatMessages([message('b', 2)], [message('a', 1), message('b', 2)])
    expect(merged.map(item => item.id)).toEqual(['a', 'b'])
  })

  it('keeps the retry id only while the text is unchanged', () => {
    let n = 0
    const next = () => `id-${++n}`
    const first = editDraft(undefined, 'hello', next)
    expect(editDraft(first, 'hello', next)).toBe(first)
    expect(editDraft(first, 'hello!', next).clientMessageId).not.toBe(first.clientMessageId)
  })

  it('normalises plain text', () => {
    expect(normalizeChatBody('  a\r\nb  ')).toBe('a\nb')
    expect(normalizeChatBody({})).toBe('')
  })
})

describe('presentation rules', () => {
  it('keeps a remembered window inside a smaller viewport', () => {
    const rect = clampChatWindowRect({ x: 1500, y: 900, width: 500, height: 600 }, { width: 800, height: 520 })
    expect(rect.x + rect.width).toBeLessThanOrEqual(800)
    expect(rect.y + rect.height).toBeLessThanOrEqual(520)
    expect(rect.x).toBeGreaterThanOrEqual(0)
    expect(rect.y).toBeGreaterThanOrEqual(0)
  })

  it('counts only messages actually on screen as viewed', () => {
    const view = { top: 100, bottom: 300 }
    expect(highestViewedSeq([
      { seq: 1, top: 20, bottom: 60 },
      { seq: 2, top: 120, bottom: 160 },
      { seq: 3, top: 340, bottom: 380 }
    ], view)).toBe(2)
  })
})

describe('chat host mounting', () => {
  it('never renders on the server (it reads window during setup)', () => {
    const app = readFileSync(new URL('../../../app/app.vue', import.meta.url), 'utf8')
    expect(app).toMatch(/<ClientOnly>\s*<ChatHost \/>\s*<\/ClientOnly>/)
  })
})
