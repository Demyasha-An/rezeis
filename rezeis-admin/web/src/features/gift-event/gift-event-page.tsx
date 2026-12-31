import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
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
import { activeLocale, cn, formatDateTime } from '@/lib/utils'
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
  GIFT_EVENT_REFRESH_MS,
  getGiftEvent,
  giftEventQueryKey,
  setGiftEventEnabled,
  topTwenty,
  type GiftEventState,
} from './gift-event-api'

/** The panel text right of the gate: which permission opens this page. */
const REQUIRED_PERMISSION = 'settings:edit'

/** Which sentence under the switch matches the server's state. */
function controlHintKey(state: GiftEventState): string {
  if (state.campaignActive) return state.enabled ? 'hintOn' : 'hintOff'
  return state.enabled ? 'hintFinishedOn' : 'hintFinishedOff'
}

function formatCount(value: number): string {
  return new Intl.NumberFormat(activeLocale()).format(value)
}

function formatClock(timestamp: number): string {
  return new Intl.DateTimeFormat(activeLocale(), { timeStyle: 'medium' }).format(timestamp)
}

/**
 * Tournament time is published in Moscow time, so the deadline line is exact
 * about what is counted: the date-time and, once, which zone it is read in.
 */
function formatTournamentTime(timestamp: string | null | undefined): string {
  return formatDateTime(timestamp)
}

function tournamentZoneLabel(): string {
  return activeLocale().startsWith('ru') ? 'МСК' : 'MSK'
}

/**
 * «Подари подарок» — the operator's side of the embedded game.
 *
 * The page controls one thing, because the server exposes one thing: whether
 * training is on. Everything else on screen is read from the same
 * `GET /api/admin/gift-event` answer and re-read every 15 seconds, so the top
 * stays live while the tab is open.
 *
 * The game runs as a safe training: nothing here promises credited days,
 * points or promo codes, and the tab never talks to the subscriptions panel.
 *
 * Once the server reports `campaignActive: false` the page says the game is
 * over and stops offering to turn training on; turning an enabled training
 * off is the one move that stays available, because the deadline does not
 * clear the flag by itself.
 */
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
  // The state the operator asked for and has not confirmed yet: `null` = no
  // dialog. The switch keeps showing the server's answer until the POST lands.
  const [request, setRequest] = useState<boolean | null>(null)

  const giftEvent = useQuery({
    queryKey: giftEventQueryKey,
    queryFn: getGiftEvent,
    refetchInterval: GIFT_EVENT_REFRESH_MS,
    refetchIntervalInBackground: false,
  })

  const toggle = useMutation({
    mutationFn: async (enabled: boolean) => {
      // Stop live reads for the length of the write: a GET answered from
      // before the POST would otherwise overwrite the confirmed state.
      await queryClient.cancelQueries({ queryKey: giftEventQueryKey })
      return setGiftEventEnabled(enabled)
    },
    onSuccess: (state) => {
      // Both endpoints answer with the full state, so the screen follows the
      // server's word, not the value the operator clicked. `isFetching` is 0
      // here (reads were cancelled above), so this write cannot be reverted
      // by an in-flight stale read; the 15s interval then re-reads as usual.
      queryClient.setQueryData(giftEventQueryKey, state)
      toast.success(
        state.enabled ? t('giftEventPage.toast.enabled') : t('giftEventPage.toast.disabled'),
      )
      setRequest(null)
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('common.error')))
      setRequest(null)
      // The switch was drawn from a read that may already be out of date.
      void queryClient.invalidateQueries({ queryKey: giftEventQueryKey })
    },
  })

  const state = giftEvent.data
  const top = topTwenty(state)
  const seconds = Math.round(GIFT_EVENT_REFRESH_MS / 1000)

  // What the open confirmation is about. After the deadline only turning an
  // enabled training off is offered; an enable confirmation that was already
  // open disappears if the deadline passes while it waits, because the server
  // would refuse the POST and the page must not offer it.
  const intent: 'enable' | 'disable' | null =
    request === null ? null : request ? (state?.campaignActive ? 'enable' : null) : 'disable'

  let confirmBody = t('giftEventPage.confirm.disableBody')
  if (intent === 'enable') {
    confirmBody = t('giftEventPage.confirm.enableBody')
  } else if (state !== undefined && !state.campaignActive) {
    confirmBody = t('giftEventPage.confirm.disableFinishedBody')
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <Gift className="h-6 w-6" />
          {t('giftEventPage.title')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('giftEventPage.subtitle')}</p>
      </header>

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
                  {t('giftEventPage.finished.description', {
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
                        : t('giftEventPage.mode.otherHint')}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={state.trainingOnly ? 'info' : 'warning'}>
                    {state.trainingOnly
                      ? t('giftEventPage.mode.training')
                      : t('giftEventPage.mode.other')}
                  </Badge>
                  {state.campaignActive ? null : (
                    <Badge variant="outline">{t('giftEventPage.status.finished')}</Badge>
                  )}
                  <Badge variant={state.enabled ? 'success' : 'secondary'}>
                    {state.enabled
                      ? t('giftEventPage.status.enabled')
                      : t('giftEventPage.status.disabled')}
                  </Badge>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-3">
                <div className="space-y-1">
                  <Label
                    id="gift-event-enabled-label"
                    htmlFor="gift-event-enabled"
                    className="text-sm font-medium"
                  >
                    {t('giftEventPage.controls.switchLabel')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t(`giftEventPage.controls.${controlHintKey(state)}`)}
                  </p>
                </div>
                <Switch
                  id="gift-event-enabled"
                  aria-labelledby="gift-event-enabled-label"
                  checked={state.enabled}
                  // After the deadline a training that is already on can still
                  // be turned off, but a training that is off stays off: the
                  // server refuses enabling once `campaignActive` is false.
                  disabled={toggle.isPending || (!state.campaignActive && !state.enabled)}
                  onCheckedChange={(checked) => {
                    if (checked && !state.campaignActive) return
                    setRequest(checked)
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

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 p-4 pb-3 sm:p-5 sm:pb-3">
                <div className="space-y-1">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Trophy className="h-4 w-4 shrink-0 text-muted-foreground" />
                    {t('giftEventPage.top.title')}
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
                  disabled={giftEvent.isFetching}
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
                    onClick={() => void giftEvent.refetch()}
                  >
                    {t('giftEventPage.error.retry')}
                  </Button>
                </div>
              ) : null}

              <CardContent className="p-0 pt-0">
                {top.length === 0 ? (
                  <p className="p-8 text-center text-sm text-muted-foreground">
                    {t('giftEventPage.top.empty')}
                  </p>
                ) : (
                  // Small screens read the board by swiping the rows sideways;
                  // the keyboard can do the same once the region is focusable.
                  <div
                    className="overflow-x-auto"
                    tabIndex={0}
                    role="region"
                    aria-label={t('giftEventPage.top.title')}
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
                  <li>{t('giftEventPage.rules.safe')}</li>
                  <li>{t('giftEventPage.rules.noAccruals')}</li>
                  <li>{t('giftEventPage.rules.noSubscriptionPanel')}</li>
                  <li>{t('giftEventPage.rules.noCarryOver')}</li>
                  <li>{t('giftEventPage.rules.serverJudged')}</li>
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
              {intent === 'enable'
                ? t('giftEventPage.confirm.enableTitle')
                : t('giftEventPage.confirm.disableTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>{confirmBody}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={toggle.isPending}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={toggle.isPending || intent === null}
              onClick={() => {
                if (intent === null) return
                toggle.mutate(intent === 'enable')
              }}
            >
              {toggle.isPending
                ? t('giftEventPage.confirm.working')
                : intent === 'enable'
                  ? t('giftEventPage.confirm.enableAction')
                  : t('giftEventPage.confirm.disableAction')}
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
