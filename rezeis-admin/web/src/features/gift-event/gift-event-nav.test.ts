/**
 * «Подари подарок» is one tab of the Growth section: the only place the
 * embedded game's training switch lives. These checks pin the shape the menu,
 * the router and the server agree on — the Growth group, the `/gift-event`
 * path, `settings:edit` as the single gate, and a label in both languages.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  canShowNavItem,
  deepLinkNavItems,
  navGroups,
  type NavItem,
} from '@/components/layout/admin-nav-config'
import { en } from '@/i18n/en'
import { ru } from '@/i18n/ru'

const HOST = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'app', 'router.tsx')
const PATH = '/gift-event'

function allItems(): readonly NavItem[] {
  return [...navGroups.flatMap((group) => group.items), ...deepLinkNavItems]
}

function giftEventItem(): NavItem {
  const found = allItems().find((item) => item.path === PATH)
  if (found === undefined) throw new Error(`no nav item points at ${PATH}`)
  return found
}

describe('«Подари подарок» in Growth', () => {
  it('is exactly one tab, and it sits in the growth group', () => {
    const growth = navGroups.find((group) => group.key === 'growth')
    expect(growth, 'the growth group is gone').toBeDefined()

    const inGrowth = (growth?.items ?? []).filter((item) => item.path === PATH)
    expect(inGrowth).toHaveLength(1)
    expect(inGrowth[0]?.key).toBe('giftEvent')

    // One key and one destination in the whole menu — no second row for the same page.
    expect(allItems().filter((item) => item.key === 'giftEvent')).toHaveLength(1)
    expect(allItems().filter((item) => item.path === PATH)).toHaveLength(1)
    expect(deepLinkNavItems.some((item) => item.key === 'giftEvent' || item.path === PATH)).toBe(false)
  })

  it('opens for settings:edit and for nobody else', () => {
    const item = giftEventItem()
    expect(item.requiredPermission).toEqual({ resource: 'settings', action: 'edit' })
    expect(item.alsoOpenedBy).toBeUndefined()

    const holding =
      (...tokens: string[]) =>
      (resource: string, action: string): boolean =>
        tokens.includes(`${resource}:${action}`)

    expect(canShowNavItem(item, true, holding('settings:edit'))).toBe(true)
    // View or any other permission is not enough; the page needs edit.
    expect(canShowNavItem(item, true, holding())).toBe(false)
    expect(canShowNavItem(item, true, holding('settings:view'))).toBe(false)
    expect(canShowNavItem(item, true, holding('wheel:edit'))).toBe(false)
  })

  it('is called «Подари подарок» in Russian and «Give a Gift» in English', () => {
    expect(ru.adminNav.items.giftEvent).toBe('Подари подарок')
    expect(en.adminNav.items.giftEvent).toBe('Give a Gift')
    expect(ru.adminNav.groups.growth).toBe('Рост')
    expect(en.adminNav.groups.growth).toBe('Growth')
    expect(ru.giftEventPage.title).toBe('Подари подарок')
    expect(en.giftEventPage.title).toBe('Give a Gift')
  })

  it('is routed to the gift event page', () => {
    const router = readFileSync(HOST, 'utf8')
    expect(router).toMatch(/const GiftEventPage = lazy\(\(\) => import\('@\/features\/gift-event\/gift-event-page'\)\)/)
    expect(router).toContain(`{ path: 'gift-event', element: withSuspense(<GiftEventPage />) }`)
  })
})
