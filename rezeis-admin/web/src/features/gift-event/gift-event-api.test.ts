import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import {
  GIFT_EVENT_TOP_LIMIT,
  getGiftEvent,
  setGiftEventEnabled,
  topTwenty,
  type GiftEventState,
} from './gift-event-api'

function giftState(overrides: Partial<GiftEventState> = {}): GiftEventState {
  return {
    enabled: false,
    campaignActive: true,
    trainingOnly: true,
    startDate: '2027-01-02T00:00:00+03:00',
    drawAt: '2027-01-12T20:00:00+03:00',
    players: 12,
    attempts: 34,
    top: [{ place: 1, name: 'Иван', catches: 5 }],
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('gift-event api client', () => {
  it('reads the state from GET /admin/gift-event and returns the payload as is', async () => {
    const payload = giftState({ enabled: true })
    const get = vi.spyOn(api, 'get').mockImplementation(async () => ({ data: payload }))

    await expect(getGiftEvent()).resolves.toEqual(payload)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/admin/gift-event')
  })

  it('carries campaignActive through untouched, also when training is still on', async () => {
    const payload = giftState({ campaignActive: false, enabled: true })
    vi.spyOn(api, 'get').mockImplementation(async () => ({ data: payload }))

    await expect(getGiftEvent()).resolves.toMatchObject({
      campaignActive: false,
      enabled: true,
      trainingOnly: true,
    })
  })

  it('turns training on with POST /admin/gift-event { enabled: true }', async () => {
    const payload = giftState({ enabled: true })
    const post = vi.spyOn(api, 'post').mockImplementation(async () => ({ data: payload }))

    await expect(setGiftEventEnabled(true)).resolves.toEqual(payload)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/admin/gift-event', { enabled: true })
  })

  it('turns training off with enabled: false and sends nothing but that flag', async () => {
    const post = vi.spyOn(api, 'post').mockImplementation(async () => ({ data: giftState() }))

    await setGiftEventEnabled(false)

    expect(post.mock.calls[0]?.[0]).toBe('/admin/gift-event')
    expect(post.mock.calls[0]?.[1]).toStrictEqual({ enabled: false })
  })
})

describe('topTwenty', () => {
  it('keeps the first twenty places in the order the server sent them', () => {
    const top = Array.from({ length: 26 }, (_, index) => ({
      place: index + 1,
      name: `Игрок ${index + 1}`,
      catches: 26 - index,
    }))

    const board = topTwenty(giftState({ top }))

    expect(board).toHaveLength(GIFT_EVENT_TOP_LIMIT)
    expect(board[0]?.place).toBe(1)
    expect(board[19]?.place).toBe(20)
    expect(board.some((entry) => entry.place === 21)).toBe(false)
  })

  it('is empty when there is no state or the server sent no list', () => {
    expect(topTwenty(undefined)).toEqual([])
    expect(topTwenty(giftState({ top: undefined as unknown as GiftEventState['top'] }))).toEqual([])
  })
})
