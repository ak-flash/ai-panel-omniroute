import { test, expect } from '@playwright/test';
import { configResponse, mockCombos, waitForBoot } from './mock-api.js';

const DEEPSEEK_USAGE = {
  plan: 'USD',
  wallet: { balance_usd: 110 },
  windows: [],
  requests: 0,
};

async function mockDashboard(
  page,
  { hasKey = true, usage = DEEPSEEK_USAGE, usageStatus = 200 } = {}
) {
  const config = configResponse({
    hasDeepseekKey: hasKey,
    providers: [
      { id: 'xkiro', name: 'xKiro', hasKey: true },
      { id: 'deepseek', name: 'DeepSeek', hasKey },
    ],
  });
  await page.route('**/api/config', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(config),
    })
  );
  await page.route('**/api/providers/xkiro/usage', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ plan: 'pro', wallet: { balance_usd: 82.31 } }),
    })
  );
  await page.route('**/api/providers/deepseek/usage', route =>
    route.fulfill({
      status: usageStatus,
      contentType: 'application/json',
      body: JSON.stringify(usage),
    })
  );
  await mockCombos(page, []);
}

test.describe('Главная: карточка DeepSeek', () => {
  test('показывает только баланс с подписью USD', async ({ page }) => {
    await mockDashboard(page);
    await page.goto('/');
    await waitForBoot(page);

    const card = page.locator('#deepseek-card');
    await expect(card).toBeVisible();
    await expect(card.locator('.provider-site-link')).toHaveAttribute(
      'href',
      'https://platform.deepseek.com/usage'
    );
    await expect(page.locator('#deepseek-balance')).toHaveText('$110.00');
    await expect(page.locator('#deepseek-plan')).toHaveText('USD');
    await expect(card.locator('.stat')).toHaveCount(1);
    await expect(page.locator('#deepseek-error')).toBeHidden();
  });

  test('скрыта, когда ключ DeepSeek не задан', async ({ page }) => {
    await mockDashboard(page, { hasKey: false });
    await page.goto('/');
    await waitForBoot(page);
    await expect(page.locator('#deepseek-card')).toBeHidden();
  });

  test('показывает ошибку, если API вернул 401', async ({ page }) => {
    await mockDashboard(page, {
      usage: { error: 'unauthorized', message: 'Неверный ключ' },
      usageStatus: 401,
    });
    await page.goto('/');
    await waitForBoot(page);
    await expect(page.locator('#deepseek-card')).toBeVisible();
    await expect(page.locator('#deepseek-error')).toContainText('Неверный ключ');
  });
});
