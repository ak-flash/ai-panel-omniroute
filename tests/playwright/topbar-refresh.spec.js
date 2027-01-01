import { test, expect } from '@playwright/test';
import { mockProviders } from './mock-api.js';

// Кнопка «Обновить» на главной: на мобильных она стоит в шапке рядом с темой
// и бургером, в бургер-меню её нет. На десктопе — как раньше, в полосе
// действий перед «Настройками».

test.describe('Главная на мобильных: «Обновить» в шапке', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await mockProviders(page);
    await page.goto('/');
  });

  test('кнопка видна в шапке, а в бургер-меню её нет', async ({ page }) => {
    const refresh = page.locator('#topbar-refresh-slot > #btn-refresh');
    await expect(refresh).toBeVisible();
    // Шапка помещается по ширине: лишняя кнопка не вызывает прокрутку
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );

    await page.locator('#btn-topbar-toggle').click();
    await expect(page.locator('#btn-settings')).toBeVisible();
    await expect(page.locator('#topbar-collapse #btn-refresh')).toHaveCount(0);
    // Кнопка в шапке не перекрыта открытым меню и остаётся доступной
    await expect(refresh).toBeVisible();
    await expect(page.locator('#btn-topbar-toggle')).toHaveAttribute('aria-expanded', 'true');
  });

  test('кнопка в шапке обновляет данные', async ({ page }) => {
    const requests = [];
    page.on('request', r => {
      if (r.url().includes('/api/providers/xkiro/usage')) requests.push(r.url());
    });
    await expect(page.locator('#wallet-balance')).toHaveText('$82.31');
    const before = requests.length;
    await page.locator('#topbar-refresh-slot > #btn-refresh').click();
    await expect.poll(() => requests.length).toBeGreaterThan(before);
  });

  test('во время обновления иконка крутится, после — кнопка снова доступна', async ({ page }) => {
    const refresh = page.locator('#topbar-refresh-slot > #btn-refresh');
    await expect(refresh).toBeEnabled();
    await page.clock.install();
    // xKiro ответит сразу, а OpenRouter — после проверки индикатора.
    const pending = Promise.withResolvers();
    await page.route('**/api/providers/openrouter/usage', route => pending.resolve(route));
    await refresh.click();
    const route = await pending.promise;
    await expect(page.locator('#status-dot')).toHaveClass(/ok/);
    await page.clock.fastForward(1000);
    await expect(refresh).toBeDisabled();
    await expect(refresh).toHaveAttribute('aria-busy', 'true');
    await expect(refresh.locator('span.icon')).toHaveCSS('animation-name', 'spin');
    await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'none');

    await route.fulfill({ json: { wallet: { balance_usd: 12.34 } } });
    await expect(page.locator('#or-balance')).toHaveText('$12.34');
    await expect(refresh).toBeEnabled();
    await expect(refresh.locator('span.icon')).toHaveCSS('animation-name', 'none');
    await expect(refresh).not.toHaveAttribute('aria-busy', 'true');
  });
});

test.describe('Главная на десктопе: «Обновить» в полосе действий', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('кнопка стоит перед «Настройками», слот в шапке пуст', async ({ page }) => {
    await mockProviders(page);
    await page.goto('/');
    await expect(page.locator('#btn-refresh')).toBeVisible();
    expect(await page.locator('#topbar-refresh-slot > *').count()).toBe(0);
    const ids = await page.evaluate(() =>
      [...document.querySelector('.topbar-actions').children].map(el => el.id)
    );
    expect(ids.indexOf('btn-refresh')).toBeGreaterThan(-1);
    expect(ids.indexOf('btn-refresh')).toBeLessThan(ids.indexOf('btn-settings'));
  });

  test('смена ширины переносит кнопку между шапкой и меню', async ({ page }) => {
    await mockProviders(page);
    await page.goto('/');
    await expect(page.locator('.topbar-actions > #btn-refresh')).toHaveCount(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#topbar-refresh-slot > #btn-refresh')).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator('.topbar-actions > #btn-refresh')).toBeVisible();
    expect(await page.locator('#topbar-refresh-slot > *').count()).toBe(0);
  });
});
