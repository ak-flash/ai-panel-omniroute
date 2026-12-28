import { test, expect } from '@playwright/test';
import { configResponse, mockCombos, waitForBoot } from './mock-api.js';

const TOOKEN_BALANCE = {
  plan: 'токены',
  wallet: { balance_tokens: 7658716 },
  today_tokens: 12340,
  windows: [],
};

const TOOKEN_USAGE_ERROR = {
  error: 'bad_response',
  message: 'В ответе /api/usage/token/ нет данных о балансе',
};

async function mockDashboard(
  page,
  { hasKey = true, usage = TOOKEN_BALANCE, usageStatus = 200 } = {}
) {
  const config = configResponse({
    hasTookenclubKey: hasKey,
    providers: [
      { id: 'xkiro', name: 'xKiro', hasKey: true },
      { id: 'tookenclub', name: 'Tooken Club', hasKey },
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
  await page.route('**/api/providers/tookenclub/usage', route =>
    route.fulfill({
      status: usageStatus,
      contentType: 'application/json',
      body: JSON.stringify(usage),
    })
  );
  await mockCombos(page, []);
}

test.describe('Главная: карточка Tooken Club', () => {
  test('показывает остаток токенов в компактном формате', async ({ page }) => {
    await mockDashboard(page);
    await page.goto('/');
    await waitForBoot(page);

    const card = page.locator('#tookenclub-card');
    await expect(card).toBeVisible();
    await expect(card.locator('.provider-site-link')).toHaveAttribute(
      'href',
      'https://tooken.club/dashboard'
    );
    await expect(page.locator('#tookenclub-balance')).toHaveText('7,66 млн');
    await expect(page.locator('#tookenclub-today-stat')).toBeVisible();
    await expect(page.locator('#tookenclub-today')).toHaveText('12,34 тыс.');
    await expect(page.locator('#tookenclub-balance-stat')).toBeVisible();
    await expect(page.locator('#tookenclub-today-stat')).toBeVisible();
    await expect(page.locator('#tookenclub-models-stat')).toHaveCount(0);
    await expect(page.locator('#tookenclub-error')).toBeHidden();
  });

  test('показывает «∞» для безлимитного ключа без баланса аккаунта', async ({ page }) => {
    await mockDashboard(page, {
      usage: {
        plan: 'токены',
        wallet: { balance_tokens: null, unlimited: true },
        today_tokens: 12340,
        windows: [],
      },
    });
    await page.goto('/');
    await waitForBoot(page);

    await expect(page.locator('#tookenclub-card')).toBeVisible();
    await expect(page.locator('#tookenclub-balance')).toHaveText('∞');
    await expect(page.locator('#tookenclub-today')).toHaveText('12,34 тыс.');
    await expect(page.locator('#tookenclub-error')).toBeHidden();
  });

  test('скрывает нулевой и неизвестный расход за сегодня', async ({ page }) => {
    for (const today of [0, null]) {
      await page.unroute('**/api/providers/tookenclub/usage');
      await mockDashboard(page, { usage: { ...TOOKEN_BALANCE, today_tokens: today } });
      await page.goto('/');
      await waitForBoot(page);
      await expect(page.locator('#tookenclub-card')).toBeVisible();
      await expect(page.locator('#tookenclub-today-stat')).toBeHidden();
    }
  });

  test('показывает ошибку, если API не вернул баланс токенов', async ({ page }) => {
    await mockDashboard(page, { usage: TOOKEN_USAGE_ERROR, usageStatus: 502 });
    await page.goto('/');
    await waitForBoot(page);

    const card = page.locator('#tookenclub-card');
    await expect(card).toBeVisible();
    await expect(page.locator('#tookenclub-error')).toContainText('нет данных о балансе');
    await expect(page.locator('#tookenclub-balance-stat')).toBeHidden();
    await expect(page.locator('#tookenclub-today-stat')).toBeHidden();
    await expect(page.locator('#tookenclub-models-stat')).toHaveCount(0);
  });

  test('скрыта, когда ключ Tooken Club не задан', async ({ page }) => {
    await mockDashboard(page, { hasKey: false });
    await page.goto('/');
    await waitForBoot(page);
    await expect(page.locator('#tookenclub-card')).toBeHidden();
  });

  test('показывает ошибку, если API вернул 401', async ({ page }) => {
    await mockDashboard(page, {
      usage: { error: 'unauthorized', message: 'Неверный ключ' },
      usageStatus: 401,
    });
    await page.goto('/');
    await waitForBoot(page);
    await expect(page.locator('#tookenclub-card')).toBeVisible();
    await expect(page.locator('#tookenclub-error')).toContainText('Неверный ключ');
  });
});
