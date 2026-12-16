import { test, expect } from '@playwright/test';
import { configResponse, mockCombos, mockProviders } from './mock-api.js';

const PROVIDERS = [
  { id: 'openrouter', name: 'OpenRouter', usedId: 'or-used', statId: 'or-today-stat' },
  {
    id: 'experiential',
    name: 'Experiential Labs',
    usedId: 'experiential-used',
    statId: 'experiential-today-stat',
  },
];

for (const provider of PROVIDERS) {
  test.describe(`Главная: ${provider.name}, расход за сегодня`, () => {
    for (const [name, todayUsd, visible] of [
      ['расход показан под балансом', 1.25, true],
      ['нулевой расход скрыт', 0, false],
      ['неизвестный расход скрыт', null, false],
    ]) {
      test(name, async ({ page }) => {
        const config = configResponse({
          providers: [
            { id: 'xkiro', name: 'xKiro', hasKey: true },
            { id: provider.id, name: provider.name, hasKey: true },
          ],
        });
        await mockProviders(page, { config });
        await mockCombos(page, []);
        await page.route(`**/api/providers/${provider.id}/usage`, route =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ wallet: { balance_usd: 82.31 }, today_usd: todayUsd }),
          })
        );
        await page.goto('/');

        await expect(
          page.locator(`#${provider.id === 'openrouter' ? 'or' : 'experiential'}-card`)
        ).toBeVisible();
        await expect(page.locator(`#${provider.usedId}`)).toHaveText(visible ? '$1.25' : '—');
        if (visible) await expect(page.locator(`#${provider.statId}`)).toBeVisible();
        else await expect(page.locator(`#${provider.statId}`)).toBeHidden();
      });
    }
  });
}
