import { describe, expect, it } from 'vitest'
import {
  isWorldArticleEligibleEntityType,
  worldArticleAudienceFromStored,
  worldArticleAudienceToStored
} from '../../../app/lib/eldra/world-article-audience'

describe('isWorldArticleEligibleEntityType', () => {
  it('excludes catalogue / rules-compendium types', () => {
    for (const type of ['species', 'class', 'item', 'spell', 'feat', 'background', 'enemy']) {
      expect(isWorldArticleEligibleEntityType(type)).toBe(false)
    }
  })

  it('excludes character-sheet-bearing types', () => {
    for (const type of ['character', 'npc', 'npc_sheet', 'pc', 'player_character']) {
      expect(isWorldArticleEligibleEntityType(type)).toBe(false)
    }
  })

  it('includes locations, factions, and arbitrary homebrew types', () => {
    for (const type of ['location', 'faction', 'homebrew_relic']) {
      expect(isWorldArticleEligibleEntityType(type)).toBe(true)
    }
  })

  it('is case-insensitive and rejects empty/missing values', () => {
    expect(isWorldArticleEligibleEntityType('LOCATION')).toBe(true)
    expect(isWorldArticleEligibleEntityType('NPC')).toBe(false)
    expect(isWorldArticleEligibleEntityType('')).toBe(false)
    expect(isWorldArticleEligibleEntityType(null)).toBe(false)
    expect(isWorldArticleEligibleEntityType(undefined)).toBe(false)
  })
})

describe('worldArticleAudienceFromStored', () => {
  it('defaults to gm-only on a missing or non-object value', () => {
    expect(worldArticleAudienceFromStored(undefined)).toEqual({ mode: 'gm-only' })
    expect(worldArticleAudienceFromStored(null)).toEqual({ mode: 'gm-only' })
    expect(worldArticleAudienceFromStored('world')).toEqual({ mode: 'gm-only' })
  })

  it('defaults to gm-only on an unrecognized mode', () => {
    expect(worldArticleAudienceFromStored({ mode: 'something-else' })).toEqual({ mode: 'gm-only' })
  })

  it('reads an explicit world reveal', () => {
    expect(worldArticleAudienceFromStored({ mode: 'world' })).toEqual({ mode: 'world' })
  })

  it('reads a specific-players reveal and drops non-string/empty entries', () => {
    expect(worldArticleAudienceFromStored({ mode: 'specific-players', accountIds: ['a', '', 42, 'b'] })).toEqual({
      mode: 'specific-players',
      accountIds: ['a', 'b']
    })
  })

  it('treats a missing accountIds array as an empty roster', () => {
    expect(worldArticleAudienceFromStored({ mode: 'specific-players' })).toEqual({
      mode: 'specific-players',
      accountIds: []
    })
  })
})

describe('worldArticleAudienceToStored', () => {
  it('round-trips all three modes', () => {
    expect(worldArticleAudienceToStored({ mode: 'gm-only' })).toEqual({ mode: 'gm-only' })
    expect(worldArticleAudienceToStored({ mode: 'world' })).toEqual({ mode: 'world' })
    expect(worldArticleAudienceToStored({ mode: 'specific-players', accountIds: ['a', 'b'] })).toEqual({
      mode: 'specific-players',
      accountIds: ['a', 'b']
    })
  })

  it('round-trips through worldArticleAudienceFromStored', () => {
    const stored = { mode: 'specific-players', accountIds: ['a', 'b'] }
    expect(worldArticleAudienceToStored(worldArticleAudienceFromStored(stored))).toEqual(stored)
  })
})
