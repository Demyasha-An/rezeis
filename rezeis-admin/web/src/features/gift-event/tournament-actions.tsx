import { useTranslation } from 'react-i18next'
import { CalendarPlus, Trophy } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { GiftClaim, GiftEventState } from './gift-event-api'

export type EventAction =
  | { kind: 'enable' | 'disable'; trainingOnly: boolean }
  | { kind: 'approve'; claim: GiftClaim }
  | { kind: 'draw' }

export function eligibleClaim(claim: GiftClaim): boolean {
  return !claim.waitingForPaid && claim.status.toLowerCase() === 'pending' && claim.days === 3 &&
    Number.isSafeInteger(claim.id) && claim.id > 0 &&
    !!claim.subscriptionId?.trim() && !!claim.userId?.trim() && !!claim.date
}

/** Recheck the exact terms shown in the dialog against the latest poll. */
export function canConfirm(
  action: EventAction, state: GiftEventState, canApprove: boolean, canDraw: boolean,
): boolean {
  switch (action.kind) {
    case 'approve':
      return state.trainingOnly === false && canApprove && !!state.claims?.some((row) =>
        eligibleClaim(row) && row.id === action.claim.id && row.days === action.claim.days &&
        row.subscriptionId === action.claim.subscriptionId && row.userId === action.claim.userId &&
        row.date === action.claim.date,
      )
    case 'draw':
      return state.trainingOnly === false && canDraw && state.campaignActive === false && state.drawn === false
    default:
      return state.trainingOnly === action.trainingOnly && state.campaignActive &&
        state.enabled !== (action.kind === 'enable')
  }
}

export function TournamentActions({
  state, busy, canApprove, canDraw, onRequest, page, loading, onPrevious, onNext,
}: {
  state: GiftEventState
  busy: boolean
  canApprove: boolean
  canDraw: boolean
  onRequest: (action: EventAction) => void
  page: number
  loading: boolean
  onPrevious: () => void
  onNext: (id: number) => void
}) {
  const { t } = useTranslation()
  const claims = state.claims?.slice(0, 100) ?? []
  const lastId = claims.at(-1)?.id
  const hasNext = state.hasMoreClaims === true && lastId !== undefined && Number.isSafeInteger(lastId)
  const ready = state.campaignActive === false && state.drawn === false
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="min-w-0">
        <CardHeader className="gap-2 p-4 sm:p-5">
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarPlus className="size-4" aria-hidden="true" />
            {t('giftEventPage.live.ledger')}
          </CardTitle>
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">{t('giftEventPage.live.pending', { total: state.pendingCount ?? '—' })}</Badge>
            <Badge variant="outline">{t('giftEventPage.live.approved', { total: state.approvedCount ?? '—' })}</Badge>
          </div>
          <CardDescription>{t('giftEventPage.live.ledgerHint')}</CardDescription>
          {!canApprove && <p className="text-sm">{t('giftEventPage.live.needApprove')}</p>}
        </CardHeader>
        <CardContent className="p-0" aria-busy={loading}>
          {loading ? (
            <p className="p-4 text-sm text-muted-foreground">{t('giftEventPage.live.loading')}</p>
          ) : claims.length === 0 ? (
            <p className="p-4 pt-0 text-sm text-muted-foreground">
              {t(page > 1 ? 'giftEventPage.live.emptyPage'
                : state.pendingCount === 0 ? 'giftEventPage.live.empty' : 'giftEventPage.live.unavailable')}
            </p>
          ) : (
            <ul key={page} aria-label={t('giftEventPage.live.ledger')} tabIndex={0}
              className="max-h-96 overflow-y-auto border-t focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              {claims.map((claim) => (
                <li key={claim.id} className="flex flex-wrap items-center justify-between gap-3 border-b p-4 last:border-0">
                  <div className="min-w-0 flex-1 space-y-1 text-sm [overflow-wrap:anywhere]">
                    <p className="font-medium">{t('giftEventPage.live.user', { user: claim.userId })}</p>
                    {claim.waitingForPaid ? (
                      <p className="font-medium text-amber-800 dark:text-amber-300">
                        {t('giftEventPage.live.waitingForPaid')}
                      </p>
                    ) : (
                      <p>{t('giftEventPage.live.subscription', { subscription: claim.subscriptionId })}</p>
                    )}
                    <p className="text-xs tabular-nums text-muted-foreground">
                      #{claim.id} · {claim.date} · {t('giftEventPage.live.days', { days: claim.days })}
                    </p>
                  </div>
                  {canApprove && (
                    <Button className="min-h-11 w-full sm:w-auto" variant="outline"
                      aria-label={`${t('giftEventPage.live.review')} #${claim.id}`}
                      disabled={busy || !eligibleClaim(claim)}
                      onClick={() => onRequest({ kind: 'approve', claim })}>
                      {t('giftEventPage.live.review')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {(page > 1 || hasNext || loading) && (
            <nav aria-label={t('giftEventPage.live.ledger')}
              className="flex flex-wrap items-center justify-between gap-2 border-t p-3">
              <Button className="min-h-11" variant="outline" disabled={busy || page === 1} onClick={onPrevious}>
                {t('giftEventPage.live.previous')}
              </Button>
              <span className="text-sm tabular-nums" aria-live="polite">
                {t('giftEventPage.live.page', { page })}
              </span>
              <Button className="min-h-11" variant="outline" disabled={busy || !hasNext}
                onClick={() => { if (hasNext) onNext(lastId) }}>
                {t('giftEventPage.live.next')}
              </Button>
            </nav>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="p-4 sm:p-5">
          <CardTitle className="flex items-center gap-2 text-base">
            <Trophy className="size-4" aria-hidden="true" />
            {t('giftEventPage.live.drawTitle')}
          </CardTitle>
          <CardDescription>
            {state.drawn === true ? t('giftEventPage.live.drawn')
              : ready ? t('giftEventPage.live.ready')
              : state.campaignActive ? t('giftEventPage.live.wait') : t('giftEventPage.live.unavailable')}
          </CardDescription>
        </CardHeader>
        {ready && (
          <CardContent className="p-4 pt-0 sm:p-5 sm:pt-0">
            {canDraw ? (
              <Button className="min-h-11 w-full" disabled={busy} onClick={() => onRequest({ kind: 'draw' })}>
                {t('giftEventPage.live.drawAction')}
              </Button>
            ) : <p className="text-sm">{t('giftEventPage.live.needDraw')}</p>}
          </CardContent>
        )}
      </Card>
    </div>
  )
}
