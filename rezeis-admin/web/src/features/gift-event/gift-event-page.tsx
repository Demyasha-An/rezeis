import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { isAxiosError } from 'axios'
import {
  CalendarClock,
  Flag,
  Gift,
  ListChecks,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Target,
  Trophy,
  Users,
  type LucideIcon,
} from 'lucide-react'

import { getErrorMessage } from '@/lib/http-errors'
import { activeLocale, cn } from '@/lib/utils'
import { holdsPermission, usePermissionStore } from '@/features/rbac/use-permission-store'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import {
  approveGiftClaim,
  drawGiftEvent,
  GIFT_EVENT_REFRESH_MS,
  getGiftEvent,
  giftEventQueryKey,
  setGiftEventEnabled,
  topTwenty,
  type GiftEventState,
} from './gift-event-api'
import { canConfirm, TournamentActions, type EventAction } from './tournament-actions'

/** The panel text right of the gate: which permission opens this page. */
const REQUIRED_PERMISSION = 'settings:edit'

/** Which sentence under the switch matches the server's state. */
function controlHintKey(state: GiftEventState): string {
  if (state.campaignActive) return state.enabled ? 'hintOn' : 'hintOff'
  return 'hintFinished'
}

function formatCount(value: number): string {
  return new Intl.NumberFormat(activeLocale()).format(value)
}

function formatClock(timestamp: number): string {
  return new Intl.DateTimeFormat(activeLocale(), {
    timeZone: 'Europe/Moscow', timeStyle: 'medium', hourCycle: 'h23',
  }).format(timestamp) + ` ${tournamentZoneLabel()}`
}

/**
 * Tournament time is published in Moscow time, so the deadline line is exact
 * about what is counted: the date-time and, once, which zone it is read in.
 */
function formatTournamentTime(timestamp: string | null | undefined): string {
  const date = new Date(timestamp ?? '')
  if (!Number.isFinite(date.getTime())) return '—'
  return new Intl.DateTimeFormat(activeLocale(), {
    timeZone: 'Europe/Moscow',
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(date)
}

function tournamentZoneLabel(): string {
  return activeLocale().startsWith('ru') ? 'МСК' : 'MSK'
}

/** The server selects training or tournament; the panel cannot change modes. */
export default function GiftEventPage() {
  const { t } = useTranslation()
  const loaded = usePermissionStore((state) => state.loaded)
  const allowed = usePermissionStore((state) => holdsPermission(state, 'settings', 'edit'))

  // Permissions arrive right after the session probe; until then the answer is
  // unknown, and showing the refusal would accuse the operator's role early.
  if (!loaded) return <Skeleton className="h-96 w-full" />

  if (!allowed) {
    return (
      <div className="space-y-6">
        <header>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Gift className="h-6 w-6" />
            {t('giftEventPage.title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('giftEventPage.subtitle')}</p>
        </header>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="h-4 w-4 shrink-0 text-muted-foreground" />
              {t('giftEventPage.accessDenied.title')}
            </CardTitle>
            <CardDescription>{t('giftEventPage.accessDenied.description')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              {t('giftEventPage.accessDenied.requiredPermission')}
            </p>
            <code className="inline-block rounded bg-muted px-2 py-1 font-mono text-xs">
              {REQUIRED_PERMISSION}
            </code>
          </CardContent>
        </Card>
      </div>
    )
  }

  return <GiftEventWorkspace />
}

function GiftEventWorkspace() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const canApprove = usePermissionStore((s) => holdsPermission(s, 'subscriptions', 'edit'))
  const canDraw = usePermissionStore((s) => holdsPermission(s, 'promocodes', 'create'))
  const [request, setRequest] = useState<EventAction | null>(null)
  const [denied, setDenied] = useState(false)
  const [cursors, setCursors] = useState<number[]>([])
  const after = cursors.at(-1)
  const pageKey = after === undefined ? giftEventQueryKey : [...giftEventQueryKey, after] as const
  const previousPage = () => setCursors((history) => history.slice(0, -1))

  const toggle = useMutation({
    retry: false,
    mutationFn: async (action: EventAction) => {
      // Stop live reads for the length of the write: a GET answered from
      // before the POST would otherwise overwrite the confirmed state.
      await queryClient.cancelQueries({ queryKey: giftEventQueryKey })
      const current = queryClient.getQueryData<GiftEventState>(pageKey)
      if (!current || !canConfirm(action, current, canApprove, canDraw)) {
        throw new Error(t('giftEventPage.live.changed'))
      }
      if (action.kind === 'approve') return approveGiftClaim(action.claim.id)
      if (action.kind === 'draw') return drawGiftEvent()
      return setGiftEventEnabled(action.kind === 'enable')
    },
    onSuccess: async (state, action) => {
      // Another observer may have started a read while the POST was pending.
      await queryClient.cancelQueries({ queryKey: giftEventQueryKey })
      queryClient.setQueryData(giftEventQueryKey, state)
      // Every write returns page one. Never put it in a cursor page's cache.
      setCursors([])
      if (action.kind === 'approve') toast.success(t('giftEventPage.live.credited'))
      else if (action.kind === 'draw') {
        if (state.drawn === true) toast.success(t('giftEventPage.live.drawn'))
        else toast.error(t('giftEventPage.live.unavailable'))
      } else if (!state.campaignActive) toast.success(t('giftEventPage.finished.title'))
      else if (!state.trainingOnly) toast.success(t(state.enabled ? 'giftEventPage.live.running' : 'giftEventPage.live.paused'))
      else toast.success(t(state.enabled ? 'giftEventPage.toast.enabled' : 'giftEventPage.toast.disabled'))
      setRequest(null)
    },
    onError: (error: unknown) => {
      const forbidden = isAxiosError(error) && error.response?.status === 403
      setDenied(forbidden)
      toast.error(forbidden ? t('giftEventPage.live.denied') : getErrorMessage(error, t('common.error')))
      setRequest(null)
      // The switch was drawn from a read that may already be out of date.
      void queryClient.invalidateQueries({ queryKey: giftEventQueryKey })
    },
  })

  const giftEvent = useQuery({
    queryKey: pageKey,
    queryFn: () => getGiftEvent(after),
    placeholderData: keepPreviousData,
    // Cursor pages can shift as claims are approved. Do not retain old rows.
    gcTime: after === undefined ? 300_000 : 0,
    enabled: !toggle.isPending,
    // Re-enabling the observer must not immediately replace the POST response.
    staleTime: GIFT_EVENT_REFRESH_MS,
    refetchInterval: toggle.isPending ? false : GIFT_EVENT_REFRESH_MS,
    refetchIntervalInBackground: false,
  })
  const refreshDisabled = toggle.isPending || giftEvent.isFetching
  const busy = toggle.isPending || giftEvent.isPlaceholderData
  const readDenied = isAxiosError(giftEvent.error) && giftEvent.error.response?.status === 403
  const state = readDenied ? undefined : giftEvent.data
  const top = topTwenty(state)
  const seconds = Math.round(GIFT_EVENT_REFRESH_MS / 1000)

  const live = state?.trainingOnly === false
  const intent = request && state && !giftEvent.isPlaceholderData &&
    canConfirm(request, state, canApprove, canDraw) ? request : null
  if (request && !intent) setRequest(null)
  const confirmKey = `giftEventPage.${live ? 'live' : 'confirm'}.${intent?.kind ?? 'disable'}`
  const claim = intent?.kind === 'approve' ? intent.claim : undefined

  return (
    <div className="space-y-6">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <Gift className="h-6 w-6" />
          {t('giftEventPage.title')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t(live ? 'giftEventPage.live.subtitle' : 'giftEventPage.subtitle')}</p>
      </header>
      {(denied || readDenied) && <p role="alert" className="text-sm text-destructive">{t('giftEventPage.live.denied')}</p>}

      {giftEvent.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : state === undefined ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="h-4 w-4 shrink-0 text-muted-foreground" />
              {t('giftEventPage.error.title')}
            </CardTitle>
            <CardDescription>{t('giftEventPage.error.description')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant="outline"
              className="gap-1.5"
              disabled={refreshDisabled}
              onClick={() => void giftEvent.refetch()}
            >
              <RefreshCw
                className={cn(
                  'h-4 w-4',
                  giftEvent.isFetching && 'animate-spin motion-reduce:animate-none',
                )}
              />
              {t('giftEventPage.error.retry')}
            </Button>
            {after !== undefined && (
              <Button variant="ghost" onClick={previousPage}>{t('giftEventPage.live.previous')}</Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {!state.campaignActive ? (
            <div
              role="status"
              className="flex gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-amber-800 dark:text-amber-300"
            >
              <Flag className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="text-sm font-medium">{t('giftEventPage.finished.title')}</p>
                <p className="text-xs">
                  {t(live ? 'giftEventPage.live.finished' : 'giftEventPage.finished.description', {
                    time: formatTournamentTime(state.drawAt),
                    zone: tournamentZoneLabel(),
                  })}
                </p>
              </div>
            </div>
          ) : null}

          <Card>
            <CardContent className="space-y-4 p-4 pt-4 sm:p-5 sm:pt-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex gap-2">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium">{t('giftEventPage.mode.title')}</p>
                    <p className="text-xs text-muted-foreground">
                      {state.trainingOnly
                        ? t('giftEventPage.mode.trainingHint')
                        : t('giftEventPage.live.modeHint')}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={state.trainingOnly ? 'info' : 'warning'}>
                    {state.trainingOnly
                      ? t('giftEventPage.mode.training')
                      : t('giftEventPage.live.mode')}
                  </Badge>
                  {!state.campaignActive ? (
                    <Badge variant="outline">{t('giftEventPage.status.finished')}</Badge>
                  ) : (
                    <Badge variant={state.enabled ? 'success' : 'secondary'}>
                      {live ? t(state.enabled ? 'giftEventPage.live.running' : 'giftEventPage.live.paused') : state.enabled
                        ? t('giftEventPage.status.enabled')
                        : t('giftEventPage.status.disabled')}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-3">
                <div className="space-y-1">
                  <Label
                    id="gift-event-enabled-label"
                    htmlFor="gift-event-enabled"
                    className="text-sm font-medium"
                  >
                    {t(live ? 'giftEventPage.live.switchLabel' : 'giftEventPage.controls.switchLabel')}
                  </Label>
                  <p id="gift-event-hint" className="text-xs text-muted-foreground">
                    {t(`giftEventPage.${live ? 'live' : 'controls'}.${controlHintKey(state)}`)}
                  </p>
                </div>
                <Switch
                  id="gift-event-enabled"
                  aria-labelledby="gift-event-enabled-label"
                  aria-describedby="gift-event-hint"
                  checked={state.campaignActive && state.enabled}
                  disabled={busy || !state.campaignActive}
                  onCheckedChange={(checked) => {
                    if (!state.campaignActive || busy) return
                    setRequest({ kind: checked ? 'enable' : 'disable', trainingOnly: state.trainingOnly })
                  }}
                />
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile
              icon={Users}
              label={t('giftEventPage.stats.players')}
              value={formatCount(state.players)}
            />
            <StatTile
              icon={Target}
              label={t('giftEventPage.stats.attempts')}
              value={formatCount(state.attempts)}
            />
            <StatTile
              icon={CalendarClock}
              label={t('giftEventPage.dates.start')}
              value={formatTournamentTime(state.startDate)}
            />
            <StatTile
              icon={Trophy}
              label={t('giftEventPage.dates.draw')}
              value={formatTournamentTime(state.drawAt)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t('giftEventPage.dates.zoneNote', { zone: tournamentZoneLabel() })}
          </p>

          {live && (
            <TournamentActions state={state} busy={busy} canApprove={canApprove}
              canDraw={canDraw} onRequest={setRequest} page={cursors.length + 1}
              loading={giftEvent.isPlaceholderData} onPrevious={previousPage}
              onNext={(id) => {
                if (!busy && id > (after ?? 0)) setCursors([...cursors, id])
              }} />
          )}

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 p-4 pb-3 sm:p-5 sm:pb-3">
                <div className="space-y-1">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Trophy className="h-4 w-4 shrink-0 text-muted-foreground" />
                    {t(live ? 'giftEventPage.live.top' : 'giftEventPage.top.title')}
                  </CardTitle>
                  <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="relative flex h-2 w-2" aria-hidden="true">
                        <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-60 motion-safe:animate-ping" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                      </span>
                      {t('giftEventPage.top.refreshNote', { seconds })}
                    </span>
                    {giftEvent.dataUpdatedAt > 0 ? (
                      <span>
                        ·{' '}
                        {t('giftEventPage.top.updatedAt', {
                          time: formatClock(giftEvent.dataUpdatedAt),
                        })}
                      </span>
                    ) : null}
                  </CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={refreshDisabled}
                  onClick={() => void giftEvent.refetch()}
                >
                  <RefreshCw
                    className={cn(
                      'h-3.5 w-3.5',
                      giftEvent.isFetching && 'animate-spin motion-reduce:animate-none',
                    )}
                  />
                  {t('giftEventPage.top.refresh')}
                </Button>
              </CardHeader>

              {giftEvent.isError ? (
                <div
                  role="alert"
                  className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 sm:mx-5"
                >
                  <span>{t('giftEventPage.top.stale')}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={refreshDisabled}
                    onClick={() => void giftEvent.refetch()}
                  >
                    {t('giftEventPage.error.retry')}
                  </Button>
                </div>
              ) : null}

              <CardContent className="p-0 pt-0">
                {top.length === 0 ? (
                  <p className="p-8 text-center text-sm text-muted-foreground">
                    {t(live ? 'giftEventPage.live.noResults' : 'giftEventPage.top.empty')}
                  </p>
                ) : (
                  // Small screens read the board by swiping the rows sideways;
                  // the keyboard can do the same once the region is focusable.
                  <div
                    className="overflow-x-auto"
                    tabIndex={0}
                    role="region"
                    aria-label={t(live ? 'giftEventPage.live.top' : 'giftEventPage.top.title')}
                  >
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-20">
                            {t('giftEventPage.top.columns.place')}
                          </TableHead>
                          <TableHead>{t('giftEventPage.top.columns.name')}</TableHead>
                          <TableHead className="text-right">
                            {t('giftEventPage.top.columns.catches')}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {top.map((entry, index) => (
                          <TableRow key={`${entry.place}-${entry.name}-${index}`}>
                            <TableCell className="font-medium tabular-nums">
                              {entry.place}
                            </TableCell>
                            <TableCell className="font-medium">
                              {entry.name.trim() === ''
                                ? t('giftEventPage.top.unnamed')
                                : entry.name}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {formatCount(entry.catches)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="h-fit">
              <CardHeader className="p-4 pb-3 sm:p-5 sm:pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <ListChecks className="h-4 w-4 shrink-0 text-muted-foreground" />
                  {t('giftEventPage.rules.title')}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0 sm:p-5 sm:pt-0">
                <ul className="list-disc space-y-2 pl-4 text-sm text-muted-foreground">
                  {live ? (
                    <>
                      <li>{t('giftEventPage.live.eligibility')}</li>
                      <li>{t('giftEventPage.live.attempts')}</li>
                      <li>{t('giftEventPage.live.score')}</li>
                      <li>{t('giftEventPage.live.reward')}</li>
                    </>
                  ) : (
                    <>
                      <li>{t('giftEventPage.rules.safe')}</li>
                      <li>{t('giftEventPage.rules.noAccruals')}</li>
                      <li>{t('giftEventPage.rules.noSubscriptionPanel')}</li>
                      <li>{t('giftEventPage.rules.noCarryOver')}</li>
                      <li>{t('giftEventPage.rules.serverJudged')}</li>
                    </>
                  )}
                </ul>
              </CardContent>
            </Card>
          </div>
        </>
      )}

      <AlertDialog
        open={intent !== null}
        onOpenChange={(open) => {
          if (!open) setRequest(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(`${confirmKey}Title`)}
            </AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere]">
              {t(`${confirmKey}Body`, { ...claim })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={toggle.isPending}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={toggle.isPending || intent === null}
              onClick={() => {
                if (!intent || toggle.isPending) return
                setDenied(false)
                toggle.mutate(intent)
              }}
            >
              {toggle.isPending
                ? t('giftEventPage.confirm.working')
                : t(`${confirmKey}Action`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function StatTile({
  icon: Icon,
  label,
  value,
}: {
  readonly icon: LucideIcon
  readonly label: string
  readonly value: string
}) {
  return (
    <Card>
      <CardContent className="space-y-1.5 p-4 pt-4">
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {label}
        </p>
        <p className="text-xl font-semibold tracking-tight tabular-nums">{value}</p>
      </CardContent>
    </Card>
  )
}
