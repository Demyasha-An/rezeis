import { api } from '@/lib/api'

/**
 * One line of the training leaderboard of the embedded «Подари подарок» game.
 * `catches` includes both completed rounds and streak bonuses.
 */
export interface GiftEventTopEntry {
  readonly place: number
  readonly name: string
  readonly catches: number
}

/**
 * What `GET /api/admin/gift-event` and `POST /api/admin/gift-event` answer.
 *
 * The contract is fixed: both calls return the whole state, so the page never
 * has to merge a toggle response with a stale read. `trainingOnly` is `true`
 * while the game runs in the safe training mode — the only mode the panel
 * controls today. `campaignActive` goes `false` after the game deadline
 * regardless of `enabled`: from then on the page shows the game as finished
 * and the only switch it still offers is turning an enabled training off.
 */
export interface GiftEventState {
  readonly enabled: boolean
  /** `false` once the game deadline has passed, whatever `enabled` says. */
  readonly campaignActive: boolean
  readonly trainingOnly: boolean
  readonly startDate: string
  readonly drawAt: string
  readonly players: number
  readonly attempts: number
  readonly top: readonly GiftEventTopEntry[]
}

/** Query key of the gift event state (prefix `['admin', 'gift-event']`). */
export const giftEventQueryKey = ['admin', 'gift-event'] as const

/** How often the open page re-reads the state to keep the top live. */
export const GIFT_EVENT_REFRESH_MS = 15_000

/** The leaderboard shows no more than twenty places. */
export const GIFT_EVENT_TOP_LIMIT = 20

/** `GET /api/admin/gift-event` — the client's `baseURL` is `/api`. */
export const getGiftEvent = () =>
  api.get<GiftEventState>('/admin/gift-event').then((response) => response.data)

/**
 * `POST /api/admin/gift-event` — switches training on or off.
 * Sends nothing but `{ enabled }`: the panel has no other lever today.
 */
export const setGiftEventEnabled = (enabled: boolean) =>
  api.post<GiftEventState>('/admin/gift-event', { enabled }).then((response) => response.data)

/** The part of the server's board the page shows: at most twenty places, in order. */
export function topTwenty(state: GiftEventState | undefined): readonly GiftEventTopEntry[] {
  const top = state?.top
  if (!Array.isArray(top)) return []
  return top.slice(0, GIFT_EVENT_TOP_LIMIT)
}
