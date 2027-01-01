import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { coreDictionaryReady, i18n, i18nReady } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'

import { GIFT_EVENT_REFRESH_MS, giftEventQueryKey, type GiftEventState } from './gift-event-api'
import GiftEventPage from './gift-event-page'

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

/**
 * «Подари подарок» after the 31.12.2026 work: the tab controls the safe
 * training of the embedded game. One switch, confirmed first; everything else
 * is read from `GET /api/admin/gift-event` — mode, rules, dates, stats and the
 * live top 20. After the deadline (`campaignActive: false`) the page shows the
 * game as over and read-only regardless of the stored flag.
 *
 * The panel speaks English in these tests (the test storage has no locale).
 */
function giftState(overrides: Partial<GiftEventState> = {}): GiftEventState {
  return {
    enabled: false,
    campaignActive: true,
    trainingOnly: true,
    startDate: '2027-01-01T21:00:00Z',
    drawAt: '2027-01-12T17:00:00Z',
    players: 1234,
    attempts: 5678,
    top: [
      { place: 1, name: 'Иван', catches: 42 },
      { place: 2, name: 'Neo', catches: 17 },
    ],
    ...overrides,
  }
}

function tournament(overrides: Partial<GiftEventState> = {}): GiftEventState {
  return giftState({
    trainingOnly: false,
    enabled: true,
    startDate: '2026-12-31T21:00:00Z',
    drawn: false,
    pendingCount: 1,
    approvedCount: 6,
    claims: [{
      id: 21, userId: 'player-1', date: '2027-01-01', days: 3,
      subscriptionId: 'sub-42', status: 'pending',
    }],
    ...overrides,
  })
}

function grant(permissions: readonly string[]): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(permissions),
    mustChangePassword: false,
    role: 'ADMIN',
    rbacRoleId: 'role-1',
    error: null,
  })
}

function serve(state: GiftEventState) {
  return vi.spyOn(api, 'get').mockImplementation(async () => ({ data: state }))
}

/**
 * Lets fake timers run out and the promise chain behind a fetch settle:
 * react-query hands the cache update to its observers through a timer of its
 * own, so the render with the new answer lands a tick after the fetch resolves.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50)
  })
}

describe('GiftEventPage', () => {
  beforeAll(async () => {
    await i18nReady
  })

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    grant(['settings:edit'])
  })

  it('pauses and resumes the tournament without exposing training or starting a draw', async () => {
    grant(['settings:edit', 'promocodes:create'])
    serve(tournament())
    const post = vi.spyOn(api, 'post')
      .mockResolvedValueOnce({ data: tournament({ enabled: false }) })
      .mockResolvedValueOnce({ data: tournament() })
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)
    const toggle = await screen.findByRole('switch', { name: 'Accept attempts' })
    expect(screen.getByText('Jan 1, 2027, 00:00')).toBeInTheDocument()
    expect(screen.queryByText(/training/i)).not.toBeInTheDocument()
    await user.click(toggle)
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    expect(await screen.findByText('Tournament paused')).toBeInTheDocument()
    expect(post).toHaveBeenCalledWith('/admin/gift-event', { enabled: false })
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument()
    await user.click(toggle)
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    expect(await screen.findByText('Attempts open')).toBeInTheDocument()
    expect(post).toHaveBeenLastCalledWith('/admin/gift-event', { enabled: true })
  })

  it('requires the extra rights independently, even when the tournament is closed', async () => {
    serve(tournament({ campaignActive: false }))
    renderWithProviders(<GiftEventPage />)
    expect(await screen.findByRole('switch')).toBeDisabled()
    expect(screen.getByText(/subscriptions:edit/)).toBeInTheDocument()
    expect(screen.getByText(/promocodes:create/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Review|Run draw/ })).not.toBeInTheDocument()
  })

  it('credits only the reviewed claim after explicit confirmation, even after closing', async () => {
    grant(['settings:edit', 'subscriptions:edit'])
    serve(tournament({ campaignActive: false }))
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: tournament({
      campaignActive: false, claims: [], pendingCount: 0, approvedCount: 7,
    }) })
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)
    const review = await screen.findByRole('button', { name: /Review #21/ })
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument()
    await user.click(review)
    const dialog = screen.getByRole('alertdialog')
    for (const detail of ['player-1', 'sub-42', '2027-01-01', '3 days', '#21']) {
      expect(dialog).toHaveTextContent(detail)
    }
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(post).not.toHaveBeenCalled()
    await user.click(review)
    await user.click(screen.getByRole('button', { name: 'Add 3 days' }))
    expect(await screen.findByText('Approved: 7')).toBeInTheDocument()
    expect(post.mock.calls).toEqual([['/admin/gift-event/approve', { id: 21, subscriptionId: 'sub-42' }]])
    expect(screen.getByText('No claims awaiting approval.')).toBeInTheDocument()
  })

  it('allows play without a VPN subscription but holds claims until a paid subscription is available', async () => {
    grant(['settings:edit', 'subscriptions:edit'])
    const paid = tournament()
    const waiting = tournament({
      claims: paid.claims?.map((row) => ({ ...row, subscriptionId: '', waitingForPaid: true })) ?? [],
    })
    vi.spyOn(api, 'get').mockResolvedValueOnce({ data: waiting }).mockResolvedValue({ data: paid })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: tournament({ claims: [], pendingCount: 0 }) })
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)
    expect(await screen.findByText('Waiting for subscription purchase')).toBeInTheDocument()
    expect(screen.getByText(/Following @d3mvpn is the only requirement/)).toHaveTextContent(
      'No VPN subscription is needed, not even a trial.',
    )
    expect(screen.getByText(/active non-trial VPN subscription after administrator approval/)).toBeInTheDocument()
    const review = screen.getByRole('button', { name: 'Review #21' })
    expect(review).toBeDisabled()
    await user.click(review)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('Subscription: sub-42')).toBeInTheDocument()
    expect(screen.queryByText('Waiting for subscription purchase')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Review #21' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('sub-42')
    expect(post).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Add 3 days' }))
    expect(await screen.findByText('No claims awaiting approval.')).toBeInTheDocument()
    expect(post.mock.calls).toEqual([['/admin/gift-event/approve', { id: 21, subscriptionId: 'sub-42' }]])
  })

  it('navigates by last ID, approves claim 101 and returns to the first page', async () => {
    grant(['settings:edit', 'subscriptions:edit'])
    const claims = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1, userId: `user-${index + 1}`, subscriptionId: `sub-${index + 1}`,
      days: 3, date: '2027-01-01', status: 'pending',
    }))
    const first = tournament({ claims: claims.slice(0, 100), pendingCount: 101, hasMoreClaims: true })
    const second = tournament({ claims: claims.slice(100), pendingCount: 101, hasMoreClaims: false })
    const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
      data: url === '/admin/gift-event?after=100' ? second : first,
    }))
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      data: { ...first, pendingCount: 100, approvedCount: 7, hasMoreClaims: false },
    })
    renderWithProviders(<GiftEventPage />)
    expect(await screen.findByText('Subscription: sub-100')).toBeInTheDocument()
    expect(screen.queryByText('Subscription: sub-101')).not.toBeInTheDocument()
    expect(screen.getByText('Previous')).toBeDisabled()
    fireEvent.click(screen.getByText('Next'))
    expect(await screen.findByText('Subscription: sub-101')).toBeInTheDocument()
    expect(get).toHaveBeenLastCalledWith('/admin/gift-event?after=100')
    expect(screen.getByText('Next')).toBeDisabled()
    fireEvent.click(screen.getByText('Previous'))
    expect(await screen.findByText('Subscription: sub-1')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(await screen.findByRole('button', { name: 'Review #101' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('sub-101')
    expect(dialog).toHaveTextContent('user-101')
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 3 days' }))
    expect(await screen.findByText('Approved: 7')).toBeInTheDocument()
    expect(post.mock.calls).toEqual([['/admin/gift-event/approve', { id: 101, subscriptionId: 'sub-101' }]])
    expect(screen.getByText('Subscription: sub-1')).toBeInTheDocument()
    expect(screen.queryByText('Previous')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Refresh'))
    await waitFor(() => expect(get).toHaveBeenLastCalledWith('/admin/gift-event'))
  }, 20_000)

  it('invalidates an open approval when polling replaces the subscription', async () => {
    grant(['settings:edit', 'subscriptions:edit'])
    const first = tournament()
    const changed = tournament({ claims: first.claims?.map((row) => ({ ...row, subscriptionId: 'sub-2' })) ?? [] })
    vi.spyOn(api, 'get').mockResolvedValueOnce({ data: first }).mockResolvedValue({ data: changed })
    const post = vi.spyOn(api, 'post').mockRejectedValue(new Error('unexpected approval'))
    vi.useFakeTimers()
    try {
      renderWithProviders(<GiftEventPage />)
      await settle()
      fireEvent.click(screen.getByRole('button', { name: /Review/ }))
      await settle()
      expect(screen.getByRole('alertdialog')).toHaveTextContent('sub-42')
      await act(async () => { await vi.advanceTimersByTimeAsync(GIFT_EVENT_REFRESH_MS) })
      await settle()
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(screen.getByText(/sub-2/)).toBeInTheDocument()
      expect(post).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs a closed tournament draw only once after confirmation', async () => {
    grant(['settings:edit', 'promocodes:create'])
    serve(tournament({ campaignActive: false }))
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: tournament({ campaignActive: false, drawn: true }) })
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)
    await user.click(await screen.findByRole('button', { name: 'Run draw' }))
    expect(post).not.toHaveBeenCalled()
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Run draw' }))
    expect(await screen.findByText('Draw completed')).toBeInTheDocument()
    expect(post.mock.calls).toEqual([['/admin/gift-event/draw', {}]])
    expect(screen.queryByRole('button', { name: 'Run draw' })).not.toBeInTheDocument()
  })

  it('shows a permission refusal instead of success on 403', async () => {
    grant(['settings:edit', 'subscriptions:edit'])
    serve(tournament())
    vi.spyOn(api, 'post').mockRejectedValue({ isAxiosError: true, response: { status: 403 } })
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)
    await user.click(await screen.findByRole('button', { name: /Review/ }))
    await user.click(screen.getByRole('button', { name: 'Add 3 days' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission')
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(screen.getByText('Pending: 1')).toBeInTheDocument()
  })

  it('shows the safe training mode, dates, stats and the top the server sent', async () => {
    const state = giftState()
    const get = serve(state)
    renderWithProviders(<GiftEventPage />)

    expect(await screen.findByRole('heading', { name: 'Give a Gift' })).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith('/admin/gift-event')

    // Current mode: training only, training off, the campaign still running.
    expect(await screen.findByText('Safe training')).toBeInTheDocument()
    expect(screen.getByText('Training is off')).toBeInTheDocument()
    expect(screen.queryByText('The game is over')).not.toBeInTheDocument()
    expect(screen.queryByText('Deadline passed')).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Training' })).toBeEnabled()

    // Stats and dates.
    expect(screen.getByText('1,234')).toBeInTheDocument()
    expect(screen.getByText('5,678')).toBeInTheDocument()
    expect(screen.getByText('Jan 2, 2027, 00:00')).toBeInTheDocument()
    expect(screen.getByText('Jan 12, 2027, 20:00')).toBeInTheDocument()
    // Tournament times are declared in Moscow time.
    expect(screen.getByText('Tournament times are shown in Moscow time (MSK).')).toBeInTheDocument()

    // Rules promise no real rewards and no subscription-panel coupling.
    expect(screen.getByText('Rules')).toBeInTheDocument()
    expect(
      screen.getByText('No subscription days, points or promo codes are credited.'),
    ).toBeInTheDocument()
    expect(screen.getByText(/does not touch the subscriptions panel/i)).toBeInTheDocument()
    expect(screen.getByText(/training progress does not carry over/i)).toBeInTheDocument()

    // The live board.
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('Иван')
    expect(rows[1]).toHaveTextContent('42')
    expect(rows[2]).toHaveTextContent('Neo')
    expect(rows[2]).toHaveTextContent('17')
    expect(screen.getByText(/Live, refreshes every 15s/)).toBeInTheDocument()
  })

  it('asks before turning training on and posts only the confirmed state', async () => {
    serve(giftState())
    const post = vi
      .spyOn(api, 'post')
      .mockImplementation(async () => ({ data: giftState({ enabled: true }) }))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    const toggle = await screen.findByRole('switch', { name: 'Training' })
    await user.click(toggle)

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Turn training on?')).toBeInTheDocument()
    expect(within(dialog).getByText(/No rewards are credited/)).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()

    // Cancel keeps the server's answer and sends nothing.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(post).not.toHaveBeenCalled()
    expect(toggle).toHaveAttribute('aria-checked', 'false')

    // Confirming posts exactly `{ enabled: true }` and follows the server state.
    await user.click(toggle)
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Turn on' }))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/gift-event', { enabled: true }))
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0]?.[1]).toStrictEqual({ enabled: true })
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'true'),
    )
    expect(screen.getByText('Training is on')).toBeInTheDocument()
    expect(toastMock.success).toHaveBeenCalledWith('Training turned on')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('asks before turning training off and sends enabled: false', async () => {
    serve(giftState({ enabled: true }))
    const post = vi
      .spyOn(api, 'post')
      .mockImplementation(async () => ({ data: giftState({ enabled: false }) }))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    const toggle = await screen.findByRole('switch', { name: 'Training' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Training is on')).toBeInTheDocument()

    await user.click(toggle)
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Turn training off?')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/gift-event', { enabled: false }))
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'false'),
    )
    expect(screen.getByText('Training is off')).toBeInTheDocument()
    expect(toastMock.success).toHaveBeenCalledWith('Training turned off')
  })

  it.each([false, true])('is read-only after the deadline with enabled=%s', async (enabled) => {
    const state = giftState({ campaignActive: false, enabled })
    const get = serve(state)
    const post = vi.spyOn(api, 'post').mockImplementation(async () => ({ data: state }))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    // Completion is stated, with the deadline the server sent.
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent('The game is over')
    expect(notice).toHaveTextContent(
      'Tournament results were scheduled for Jan 12, 2027, 20:00 MSK. Training has ended.',
    )
    expect(screen.getByText('Deadline passed')).toBeInTheDocument()
    expect(screen.queryByText('Training is on')).not.toBeInTheDocument()
    expect(screen.getByText('Read only. Players cannot start new attempts.')).toBeInTheDocument()

    // Turning on is not offered: the switch is off and locked, a click opens nothing.
    const toggle = screen.getByRole('switch', { name: 'Training' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(toggle).toBeDisabled()
    await user.click(toggle)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledWith('/admin/gift-event')

    // Final stats stay readable.
    expect(screen.getByText('1,234')).toBeInTheDocument()
    expect(screen.getByText('Иван')).toBeInTheDocument()
  })

  it.each([false, true])('drops confirmation at the deadline with enabled=%s', async (enabled) => {
    vi.useFakeTimers()
    try {
      vi.spyOn(api, 'get')
        .mockImplementationOnce(async () => ({ data: giftState({ enabled }) }))
        .mockImplementation(async () => ({ data: giftState({ campaignActive: false, enabled }) }))
      const post = vi
        .spyOn(api, 'post')
        .mockImplementation(async () => ({ data: giftState({ campaignActive: false, enabled: false }) }))
      renderWithProviders(<GiftEventPage />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await settle()
      fireEvent.click(screen.getByRole('switch', { name: 'Training' }))
      await settle()
      expect(screen.getByRole('alertdialog')).toBeInTheDocument()

      // The next live read reports that the deadline has passed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(GIFT_EVENT_REFRESH_MS)
      })
      await settle()

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent('The game is over')
      expect(screen.getByRole('switch', { name: 'Training' })).toBeDisabled()
      expect(post).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the switch on the server state when the toggle is refused', async () => {
    serve(giftState())
    const post = vi.spyOn(api, 'post').mockRejectedValue(new Error('settings.edit is required'))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    const toggle = await screen.findByRole('switch', { name: 'Training' })
    await user.click(toggle)
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn on' }),
    )

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('settings.edit is required'))
    expect(post).toHaveBeenCalledWith('/admin/gift-event', { enabled: true })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('Training is off')).toBeInTheDocument()
  })

  it('pauses reads during POST, discards a competing read and resumes polling', async () => {
    vi.useFakeTimers()
    try {
      const get = serve(giftState())
      const client = new QueryClient()
      let finishWrite!: () => void
      const pending = new Promise<void>((resolve) => { finishWrite = resolve })
      vi.spyOn(api, 'post').mockImplementation(async () => {
        await pending
        return { data: giftState({ enabled: true, players: 777 }) }
      })
      renderWithProviders(
        <QueryClientProvider client={client}>
          <GiftEventPage />
        </QueryClientProvider>,
      )
      await settle()
      fireEvent.click(screen.getByRole('switch'))
      await settle()
      fireEvent.click(screen.getByRole('button', { name: 'Turn on' }))
      await settle()
      const refresh = screen.getByRole('button', { name: 'Refresh' })
      expect(refresh).toBeDisabled()
      fireEvent.click(refresh)
      await act(async () => { await vi.advanceTimersByTimeAsync(GIFT_EVENT_REFRESH_MS * 2) })
      expect(get).toHaveBeenCalledTimes(1)

      // Simulate another consumer reading the same cache key during the write.
      let finishRead!: () => void
      const lateRead = new Promise<void>((resolve) => { finishRead = resolve })
      const competing = client.fetchQuery({
        queryKey: giftEventQueryKey,
        staleTime: 0,
        queryFn: async () => {
          await lateRead
          return giftState()
        },
      }).catch(() => undefined)
      finishWrite()
      await settle()
      expect(screen.getByText('777')).toBeInTheDocument()
      finishRead()
      await competing
      await settle()
      expect(screen.getByRole('switch')).toBeChecked()
      expect(screen.getByText('777')).toBeInTheDocument()
      expect(refresh).toBeEnabled()
      await act(async () => { await vi.advanceTimersByTimeAsync(GIFT_EVENT_REFRESH_MS) })
      await settle()
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let a stale in-flight read overwrite the confirmed toggle answer', async () => {
    // A background read that started before the POST answers after it with
    // the old state: without cancelling reads on write, the switch would flip
    // back to "off" even though the server had already confirmed "on".
    let resolveStaleRead: ((value: { data: GiftEventState }) => void) | null = null
    vi.spyOn(api, 'get')
      .mockImplementationOnce(async () => ({ data: giftState({ enabled: false }) }))
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveStaleRead = resolve
          }),
      )
    const post = vi
      .spyOn(api, 'post')
      .mockImplementation(async () => ({ data: giftState({ enabled: true }) }))
    renderWithProviders(<GiftEventPage />)

    vi.useFakeTimers()
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await settle()
      expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'false')

      // Start a live read (Refresh) and leave it unanswered.
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(resolveStaleRead).not.toBeNull()

      // Toggle while that read is still in flight.
      fireEvent.click(screen.getByRole('switch', { name: 'Training' }))
      await settle()
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Turn on' }),
      )
      await settle()
      expect(post).toHaveBeenCalledWith('/admin/gift-event', { enabled: true })
      expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'true')

      // Now the stale read answers with the old "off" state.
      await act(async () => {
        resolveStaleRead?.({ data: giftState({ enabled: false }) })
        await vi.advanceTimersByTimeAsync(0)
      })
      await settle()

      expect(screen.getByRole('switch', { name: 'Training' })).toHaveAttribute('aria-checked', 'true')
      expect(screen.getByText('Training is on')).toBeInTheDocument()
      expect(toastMock.success).toHaveBeenCalledWith('Training turned on')
    } finally {
      vi.useRealTimers()
    }
  })

  it('draws no more than twenty places even when the server sends more', async () => {
    const top = Array.from({ length: 24 }, (_, index) => ({
      place: index + 1,
      name: `Игрок ${index + 1}`,
      catches: 100 - index,
    }))
    serve(giftState({ top }))
    renderWithProviders(<GiftEventPage />)

    const table = await screen.findByRole('table')
    // Header + twenty places.
    expect(within(table).getAllByRole('row')).toHaveLength(21)
    expect(within(table).getByText('Игрок 20')).toBeInTheDocument()
    expect(within(table).queryByText('Игрок 21')).not.toBeInTheDocument()
  })

  it('says the training has no results yet when the board is empty', async () => {
    serve(giftState({ top: [] }))
    renderWithProviders(<GiftEventPage />)

    expect(await screen.findByText('No training results yet.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('refreshes the board on request and shows the new answer', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockImplementationOnce(async () => ({ data: giftState() }))
      .mockImplementation(async () => ({
        data: giftState({
          players: 4321,
          top: [{ place: 1, name: 'Новичок', catches: 99 }],
        }),
      }))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    expect(await screen.findByText('Иван')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))

    expect(await screen.findByText('Новичок')).toBeInTheDocument()
    expect(screen.getByText('4,321')).toBeInTheDocument()
    expect(screen.queryByText('Иван')).not.toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('keeps the top live by re-reading the state on the refresh interval', async () => {
    vi.useFakeTimers()
    try {
      const get = vi
        .spyOn(api, 'get')
        .mockImplementationOnce(async () => ({ data: giftState() }))
        .mockImplementation(async () => ({
          data: giftState({
            players: 4321,
            top: [{ place: 1, name: 'Новичок', catches: 99 }],
          }),
        }))
      renderWithProviders(<GiftEventPage />)

      // The first read lands.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      await settle()
      expect(get).toHaveBeenCalledTimes(1)
      expect(screen.getByText('1,234')).toBeInTheDocument()

      // Not yet: the interval has not passed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(GIFT_EVENT_REFRESH_MS - 1_000)
      })
      expect(get).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      await settle()

      expect(get).toHaveBeenCalledTimes(2)
      expect(screen.getByText('4,321')).toBeInTheDocument()
      expect(screen.getByText('Новичок')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a role without settings:edit and asks the server for nothing', () => {
    grant(['settings:view', 'wheel:edit'])
    const get = serve(giftState())
    renderWithProviders(<GiftEventPage />)

    expect(screen.getByText('Access restricted')).toBeInTheDocument()
    expect(screen.getByText('settings:edit')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(get).not.toHaveBeenCalled()
  })

  it('says the game state did not load and retries on request', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockRejectedValueOnce(new Error('503'))
      .mockImplementation(async () => ({ data: giftState() }))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    expect(await screen.findByText('Could not load the game state')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Safe training')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Training' })).toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('keeps the last board visible and says it may be stale when a refresh fails', async () => {
    vi.spyOn(api, 'get')
      .mockImplementationOnce(async () => ({ data: giftState() }))
      .mockRejectedValue(new Error('503'))
    const user = userEvent.setup()
    renderWithProviders(<GiftEventPage />)

    expect(await screen.findByText('Иван')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not refresh the top')
    expect(screen.getByText('Иван')).toBeInTheDocument()
    expect(screen.getByText('1,234')).toBeInTheDocument()
  })

  it('names the Moscow zone in Russian as МСК, not the English abbreviation', async () => {
    await coreDictionaryReady('ru')
    await act(async () => {
      await i18n.changeLanguage('ru')
    })
    try {
      serve(giftState({ campaignActive: false, enabled: true }))
      renderWithProviders(<GiftEventPage />)

      expect(await screen.findByRole('heading', { name: 'Подари подарок' })).toBeInTheDocument()
      expect(await screen.findByRole('status')).toHaveTextContent('12 янв. 2027 г., 20:00 МСК')
      expect(screen.getByText('2 янв. 2027 г., 00:00')).toBeInTheDocument()
      expect(screen.getByRole('switch')).toBeDisabled()
      expect(screen.queryByText('Тренировки включены')).not.toBeInTheDocument()
      expect(
        await screen.findByText('Сроки турнира указаны по московскому времени (МСК).'),
      ).toBeInTheDocument()
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }
  })
})
