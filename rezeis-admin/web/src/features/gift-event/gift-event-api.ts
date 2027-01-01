import { api } from '@/lib/api'

/**
 * One line of the «Подари подарок» leaderboard. `catches` is the server score.
 */
export interface GiftEventTopEntry {
  readonly place: number
  readonly name: string
  readonly catches: number
}

export interface GiftClaim {
  readonly id: number
  readonly userId: string
  readonly date: string
  readonly days: number
  readonly subscriptionId: string
  readonly waitingForPaid?: boolean
  readonly status: string
}

/** GET and all writes return a full snapshot. Training omits the ledger. */
export interface GiftEventState {
  readonly enabled: boolean
  /** `false` once the game deadline has passed, whatever `enabled` says. */
  readonly campaignActive: boolean
  readonly trainingOnly: boolean
  readonly drawn?: boolean
  readonly pendingCount?: number
  readonly approvedCount?: number
  readonly claims?: readonly GiftClaim[]
  readonly hasMoreClaims?: boolean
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
export const getGiftEvent = (after?: number) =>
  api.get<GiftEventState>(after === undefined ? '/admin/gift-event' : `/admin/gift-event?after=${after}`)
    .then((response) => response.data)

/** Toggles attempts in the server-selected mode, never the mode itself. */
export const setGiftEventEnabled = (enabled: boolean) =>
  api.post<GiftEventState>('/admin/gift-event', { enabled }).then((response) => response.data)

export const approveGiftClaim = ({ id, subscriptionId }: GiftClaim) =>
  api.post<GiftEventState>('/admin/gift-event/approve', { id, subscriptionId }).then((response) => response.data)

export const drawGiftEvent = () =>
  api.post<GiftEventState>('/admin/gift-event/draw', {}).then((response) => response.data)

/** The part of the server's board the page shows: at most twenty places, in order. */
export function topTwenty(state: GiftEventState | undefined): readonly GiftEventTopEntry[] {
  const top = state?.top
  if (!Array.isArray(top)) return []
  return top.slice(0, GIFT_EVENT_TOP_LIMIT)
}
