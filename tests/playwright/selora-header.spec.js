import { test, expect } from '@playwright/test';
import { configResponse, mockCombos, waitForBoot } from './mock-api.js';

// Шапка Selora на мобильных: имя, план, подписка и баланс должны
// умещаться в одну строку даже на узких экранах, без переноса и обрезки.

const SELORA_USAGE = {
  plan: 'lunar',
  wallet: { balance_usd: 6.84, held_usd: 0 },
  subscription: {
    ends_at: '2027-12-27T00:00:00.000Z',
    days_left: 359,
    trial: false,
  },
  windows: [
    { kind: 'short', spent_usd: 1, cap_usd: 10, window_sec: 14400, resets_in_sec: 3600 },
    { kind: 'long', spent_usd: 5, cap_usd: 100, window_sec: 604800, resets_in_sec: 86400 },
  ],
};

async function mockSelora(page) {
  const config = configResponse({
    hasSeloraKey: true,
    hasAgentrouterKey: false,
    hasExperientialKey: false,
    hasOpenrouterKey: false,
    providers: [
      { id: 'xkiro', name: 'xKiro', site: 'https://xkiro.com/dashboard', hasKey: true },
      { id: 'selora', name: 'Selora', site: 'https://selora.lol', hasKey: true },
    ],
  });
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    const body =
      pathname === '/api/config'
        ? config
        : pathname.endsWith('/usage')
          ? SELORA_USAGE
          : pathname === '/api/antigravity-quota'
            ? { error: 'no_token' }
            : {};
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await mockCombos(page, []);
}

const WIDTHS = [320, 360, 390];

test.describe('Главная: шапка Selora на мобильных', () => {
  for (const width of WIDTHS) {
    test(`имя, план, подписка и баланс — в одну строку (${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockSelora(page);
      await page.goto('/');
      await waitForBoot(page);

      const hero = page.locator('#selora-card .ar-hero');
      await expect(page.locator('#selora-card')).toBeVisible();
      await expect(page.locator('#selora-card .provider-name-badge')).toHaveText('Selora');
      await expect(page.locator('#selora-plan')).toHaveText('LUNAR');
      await expect(page.locator('#selora-sub')).toHaveText('359 дн');
      await expect(page.locator('#selora-balance')).toHaveText('$6.84');

      const geometry = await hero.evaluate(el => {
        const rects = [...el.children].map(child => child.getBoundingClientRect());
        const heroRect = el.getBoundingClientRect();
        const planRect = el.querySelector('#selora-plan').getBoundingClientRect();
        const subRect = el.querySelector('#selora-sub').getBoundingClientRect();
        return {
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          tops: rects.map(rect => rect.top),
          rights: rects.map(rect => rect.right),
          heroRight: heroRect.right,
          padRight: heroRect.right - Math.max(...rects.map(rect => rect.right)),
          planRight: planRect.right,
          subLeft: subRect.left,
          balanceFont: getComputedStyle(el.querySelector('#selora-balance')).fontSize,
        };
      });

      // Строка не вызывает горизонтальную прокрутку и ничего не обрезает.
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
      expect(Math.max(...geometry.rights)).toBeLessThanOrEqual(geometry.heroRight);
      expect(geometry.planRight).toBeLessThanOrEqual(geometry.subLeft);
      // Все элементы шапки выровнены по одной строке (без переноса).
      expect(Math.max(...geometry.tops) - Math.min(...geometry.tops)).toBeLessThan(8);
      // Баланс — как у xKiro в шапке: 20px и правый отступ 16px.
      expect(geometry.balanceFont).toBe('20px');
      expect(geometry.padRight).toBe(16);
    });
  }
});
