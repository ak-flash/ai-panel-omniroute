import { test, expect } from '@playwright/test';
import { mockProviders, configResponse } from './mock-api.js';

// Единое состояние загрузки страницы (пункт 10 плана улучшений):
// offline/timeout, истёкшая сессия, upstream error и повтор с backoff.

/** Конфиг-маршрут нужен всегда — без него страница не инициализируется. */
async function mockConfig(page) {
  await page.route('**/api/config', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(configResponse()),
    })
  );
}

test.describe('Главная: состояния загрузки и ошибок', () => {
  test('успешная загрузка: статус ok и время обновления', async ({ page }) => {
    await mockProviders(page);
    await page.goto('/');
    await expect(page.locator('#wallet-balance')).toHaveText('$82.31');
    const dot = page.locator('#status-dot');
    await expect(dot).toHaveClass(/ok/);
    // Время последнего успешного обновления показано в шапке
    await expect(page.locator('#updated')).toBeVisible();
  });

  test('ошибка без данных: ошибка в карточке, блоки статистики скрыты', async ({ page }) => {
    await mockConfig(page);
    await page.route('**/api/providers/xkiro/usage', route =>
      route.fulfill({ status: 502, body: JSON.stringify({ error: 'provider_error' }) })
    );
    await page.goto('/');
    // 502 повторяется с backoff, затем показывается ошибка
    await expect(page.locator('#status-dot')).toHaveClass(/err/, { timeout: 15000 });
    // Причина — в карточке провайдера, а не в баннере сверху
    await expect(page.locator('#banner')).toBeHidden();
    await expect(page.locator('#cards-error')).toBeVisible();
    await expect(page.locator('#cards-error')).toContainText('provider_error');
    // Пустые skeleton-блоки не занимают место
    await expect(page.locator('#card-short')).toBeHidden();
    await expect(page.locator('#card-long')).toBeHidden();
    await expect(page.locator('#card-free')).toBeHidden();
    await expect(page.locator('#card-wallet')).toBeHidden();
    await expect(page.locator('#cards')).toHaveClass(/card-error/);
    // Имя провайдера остаётся в шапке, ошибка — в теле карточки
    await expect(page.locator('#stats-provider')).toBeVisible();
    await expect(page.locator('#stats-provider')).toHaveText('xKiro');
    await expect(page.locator('#cards > .provider-card-head #cards-error')).toHaveCount(0);
  });

  test('карточка другого провайдера: ошибка в теле, пустая статистика скрыта', async ({ page }) => {
    await mockProviders(page);
    await page.route('**/api/providers/openrouter/usage', route =>
      route.fulfill({ status: 403, body: JSON.stringify({ error: 'invalid_key' }) })
    );
    await page.goto('/');
    await expect(page.locator('#or-error')).toBeVisible();
    await expect(page.locator('#or-error')).toContainText('Не удалось получить баланс');
    // Имя провайдера остаётся в шапке, блоки с нулевыми данными скрыты
    await expect(page.locator('#or-card .provider-name-badge')).toHaveText('OpenRouter');
    await expect(page.locator('#or-card')).toHaveClass(/card-error/);
    await expect(page.locator('#or-card .stats-row')).toBeHidden();
  });

  test('восстановление после ошибки: блоки статистики возвращаются', async ({ page }) => {
    await mockConfig(page);
    await page.route('**/api/providers/xkiro/usage', route =>
      route.fulfill({ status: 502, body: JSON.stringify({ error: 'provider_error' }) })
    );
    await page.goto('/');
    await expect(page.locator('#cards-error')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#cards .stats-row')).toBeHidden();

    // Провайдер снова отвечает — следующий запрос возвращает данные
    await page.unroute('**/api/providers/xkiro/usage');
    await page.route('**/api/providers/xkiro/usage', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          plan: 'pro',
          wallet: { balance_usd: 82.31, held_usd: 0 },
          windows: [
            { kind: 'short', window_sec: 18000, spent_usd: 1, cap_usd: 10, resets_in_sec: 3600 },
          ],
          free_tokens: null,
        }),
      })
    );
    await page.locator('#btn-refresh').click();
    await expect(page.locator('#wallet-balance')).toHaveText('$82.31');
    await expect(page.locator('#cards-error')).toBeHidden();
    await expect(page.locator('#cards .stats-row')).toBeVisible();
    await expect(page.locator('#card-short')).toBeVisible();
    await expect(page.locator('#cards')).not.toHaveClass(/card-error/);
  });

  test('ошибка после успеха: stale с временем последнего обновления', async ({ page }) => {
    await mockProviders(page);
    await page.goto('/');
    await expect(page.locator('#wallet-balance')).toHaveText('$82.31');

    // Дальнейшие обновления падают: сетевая ошибка (offline)
    await page.route('**/api/providers/xkiro/usage', route => route.abort());
    // Возврат на вкладку триггерит обновление не чаще раза в минуту —
    // жмём «Обновить» явно
    await page.locator('#btn-refresh').click();
    await expect(page.locator('#status-dot')).toHaveClass(/stale/, { timeout: 15000 });
    await expect(page.locator('#status-text')).toContainText(/Данные от \d{2}:\d{2}/);
    // Устаревшие данные остаются на экране, ошибка — в теле карточки
    await expect(page.locator('#wallet-balance')).toHaveText('$82.31');
    await expect(page.locator('#cards-error')).toBeVisible();
    await expect(page.locator('#banner')).toBeHidden();
  });

  test('не-JSON ответ (WAF 521): причина в карточке, skeleton скрыт', async ({ page }) => {
    await mockConfig(page);
    await page.route('**/api/providers/xkiro/usage', route =>
      route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'bad_response',
          message: 'Провайдер вернул не-JSON ответ (HTTP 521, text/html; charset=UTF-8)',
        }),
      })
    );
    await page.goto('/');
    await expect(page.locator('#status-dot')).toHaveClass(/err/, { timeout: 15000 });
    await expect(page.locator('#banner')).toBeHidden();
    await expect(page.locator('#cards-error')).toContainText(
      'Не удалось получить статистику — Провайдер вернул не-JSON ответ (HTTP 521'
    );
    await expect(page.locator('#cards .stats-row')).toBeHidden();
  });

  test('истёкшая сессия (401): карточка показывает предложение войти', async ({ page }) => {
    await mockConfig(page);
    await page.route('**/api/providers/xkiro/usage', route =>
      route.fulfill({ status: 401, body: JSON.stringify({ error: 'auth_required' }) })
    );
    await page.goto('/');
    // 401 не повторяется — ошибка показывается сразу, в карточке
    await expect(page.locator('#status-dot')).toHaveClass(/err/, { timeout: 5000 });
    await expect(page.locator('#cards-error')).toContainText(/Сессия истекла/i);
    await expect(page.locator('#banner')).toBeHidden();
  });

  test('открытый circuit breaker: статус с временем повтора', async ({ page }) => {
    await mockConfig(page);
    await page.route('**/api/providers/xkiro/usage', route =>
      route.fulfill({
        status: 503,
        body: JSON.stringify({ error: 'provider_circuit_open', retry_after_ms: 2000 }),
      })
    );
    await page.goto('/');
    await expect(page.locator('#status-dot')).toHaveClass(/err/, { timeout: 15000 });
    await expect(page.locator('#status-text')).toContainText(/повтор через \d+ с/);
  });
});
