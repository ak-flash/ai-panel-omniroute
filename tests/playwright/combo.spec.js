/* ============================================================
   Playwright — страница «Combo»: список маршрутов, targets,
   выключение модели и перестановка (PUT в OmniRoute).

   Все обращения к OmniRoute идут через серверный прокси
   /omniroute/* и подменяются: тесты не требуют запущенного
   OmniRoute и не зависят от состояния dev-базы.
   ============================================================ */

import { test, expect } from '@playwright/test';
import { configResponse, waitForBoot } from './mock-api.js';

const COMBO_A = {
  id: 'combo-a',
  name: 'Основной',
  models: [
    { id: 1, providerId: 'xkiro', model: 'gpt-4o', weight: 0 },
    { id: 2, providerId: 'openrouter', model: 'gpt-4o-mini', weight: 0 },
    { id: 3, providerId: 'xkiro', model: 'claude-sonnet', weight: 2 },
  ],
};

const COMBO_B = {
  id: 'combo-b',
  name: 'Запасной',
  models: [{ id: 4, providerId: 'xkiro', model: 'gpt-4o', weight: 0 }],
};

const XKIRO_MODELS = {
  data: [
    {
      id: 'gpt-4o',
      display_name: 'GPT-4o',
      access_tier: 'paid',
      pricing: { input: 2.5, output: 10 },
    },
    {
      id: 'claude-sonnet',
      display_name: 'Claude Sonnet',
      access_tier: 'paid',
      pricing: { input: 3, output: 15 },
    },
  ],
};

const OPENROUTER_MODELS = {
  data: [
    {
      id: 'gpt-4o-mini',
      display_name: 'GPT-4o mini',
      access_tier: 'free',
      pricing: { input: 0.15, output: 0.6 },
    },
  ],
};

/**
 * Подменяет прокси OmniRoute. PUT собираются в puts, чтобы проверить
 * фактический порядок моделей в сохранённом combo.
 */
async function mockOmni(page, { combos = [COMBO_A, COMBO_B], puts = [], configPuts = [] } = {}) {
  // Playwright применяет маршруты в обратном порядке регистрации, поэтому
  // catch-all обязан идти первым, иначе он перехватит и списки, и PUT.
  await page.route('**/omniroute/**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [] }),
    })
  );
  await page.route('**/api/config', async route => {
    if (route.request().method() === 'PUT') {
      configPuts.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(configResponse({ comboActive: 'combo-a' })),
    });
  });
  await page.route('**/api/coding-ratings', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ source: 'none', ratings: {} }),
    })
  );
  await page.route('**/api/providers/xkiro/models', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(XKIRO_MODELS),
    })
  );
  await page.route('**/api/providers/openrouter/models', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(OPENROUTER_MODELS),
    })
  );
  await page.route('**/omniroute/api/usage/call-logs*', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [] }),
    })
  );
  await page.route('**/omniroute/api/combos', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: combos }),
    })
  );
  for (const combo of combos) {
    await page.route('**/omniroute/api/combos/' + combo.id, async route => {
      if (route.request().method() === 'PUT') {
        puts.push(route.request().postDataJSON());
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }
      // Детали combo — сам объект, без обёртки: страница читает data.models
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(combo),
      });
    });
  }
}

async function checkMockedModel(page, { status = 200, body }) {
  const requests = [];
  await mockOmni(page, {
    combos: [
      {
        ...COMBO_A,
        models: [{ id: 1, providerId: 'agentrouter', model: 'agentrouter/gpt-6.1-sol', weight: 0 }],
      },
    ],
  });
  await page.route('**/api/providers/agentrouter/models', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [] }),
    })
  );
  await page.route('**/omniroute/v1/chat/completions', route => {
    requests.push({ method: route.request().method(), body: route.request().postDataJSON() });
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/combo.html');
  await waitForBoot(page);
  const row = page.locator('#combo-models-list li').filter({ hasText: 'agentrouter/gpt-6.1-sol' });
  const check = row.getByRole('button', { name: 'Проверить модель agentrouter/gpt-6.1-sol' });
  await check.click();
  return { requests, row, check };
}

test.describe('Страница «Combo»', () => {
  test('проверка модели отправляет один POST и показывает задержку', async ({ page }) => {
    const { requests, row } = await checkMockedModel(page, {
      body: { choices: [{ message: { content: [{ type: 'text', text: 'pong' }] } }] },
    });
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toEqual({
      method: 'POST',
      body: {
        model: 'agentrouter/gpt-6.1-sol',
        messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }],
        max_tokens: 4096,
        stream: false,
      },
    });
    const latency = row.locator('.combo-test-ms.combo-test-ok');
    await expect(latency).toBeVisible();
    await expect(latency).toHaveText(/^\d+ мс$/);
    expect(requests).toHaveLength(1);
  });

  test('проверка модели сохраняет ошибку пустого ответа upstream без повтора', async ({ page }) => {
    const detail = 'Upstream returned an empty response';
    const { requests, row, check } = await checkMockedModel(page, {
      status: 502,
      body: { error: { message: detail } },
    });
    await expect(check).toHaveClass(/combo-test-err/);
    await expect(check).toHaveAttribute('title', detail + ' — проверить снова');
    await expect(page.getByRole('alert')).toContainText('Проверка не удалась: ' + detail);
    await expect(row.locator('.combo-test-ok')).toHaveCount(0);
    expect(requests).toHaveLength(1);
  });

  test('проверка модели отклоняет HTTP 200 без содержимого ответа', async ({ page }) => {
    const { requests, row, check } = await checkMockedModel(page, { body: {} });
    await expect(check).toHaveClass(/combo-test-err/);
    await expect(page.getByRole('alert')).toContainText('Проверка не удалась:');
    await expect(row.locator('.combo-test-ok')).toHaveCount(0);
    expect(requests).toHaveLength(1);
  });

  test('список combo загружен, выбрана активная, targets на месте', async ({ page }) => {
    await mockOmni(page);
    await page.goto('/combo.html');
    await waitForBoot(page);

    const select = page.locator('#combo-select');
    await expect(select.locator('option')).toHaveCount(2);
    await expect(select).toHaveValue('combo-a');

    const items = page.locator('#combo-models-list li');
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText('gpt-4o');
    await expect(items.nth(0)).toHaveClass(/top/);
    await expect(items.nth(1)).toContainText('gpt-4o-mini');
    await expect(items.nth(2)).toContainText('claude-sonnet');
  });

  test('кнопка в блоке последних combo-запросов перезагружает таблицу', async ({ page }) => {
    await mockOmni(page);

    const logRow = model => ({
      timestamp: new Date().toISOString(),
      comboName: 'Основной',
      requestedModel: 'combo-a',
      model,
      provider: 'xkiro',
      status: 200,
      tokens: { in: 10, out: 5 },
    });
    let payload = { data: [logRow('gpt-4o')] };
    let calls = 0;
    // Регистрируется после mockOmni — перехватывает call-logs вместо catch-all.
    await page.route('**/omniroute/api/usage/call-logs*', route => {
      calls += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    });

    await page.goto('/combo.html');
    await waitForBoot(page);

    const body = page.locator('#combo-recent-body');
    await expect(body).toContainText('gpt-4o');

    const refresh = page
      .locator('#combo-recent')
      .getByRole('button', { name: 'Обновить последние combo-запросы' });
    await expect(refresh).toBeVisible();

    const before = calls;
    payload = { data: [logRow('claude-sonnet')] };
    await refresh.click();

    await expect(body).toContainText('claude-sonnet');
    expect(calls).toBeGreaterThan(before);
  });

  test('провайдер в последних combo-запросах — ссылка на его сайт', async ({ page }) => {
    await mockOmni(page);
    await page.route('**/omniroute/api/usage/call-logs*', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              timestamp: new Date().toISOString(),
              comboName: 'Основной',
              requestedModel: 'combo-a',
              model: 'gpt-4o',
              provider: 'openrouter',
              status: 200,
            },
          ],
        }),
      })
    );

    await page.goto('/combo.html');
    await waitForBoot(page);

    const link = page.locator('#combo-recent-body td[data-label="Провайдер"] a');
    await expect(link).toHaveText('openrouter');
    await expect(link).toHaveAttribute('href', 'https://openrouter.ai');
    await expect(link).toHaveAttribute('target', '_blank');
  });

  test('кнопки-иконки «Обновить» держат иконку по центру', async ({ page }) => {
    await mockOmni(page);
    await page.goto('/combo.html');
    await waitForBoot(page);

    for (const id of ['combo-refresh', 'combo-recent-refresh']) {
      const button = page.locator(`#${id}`);
      await expect(button).toBeVisible();
      const offsets = await button.evaluate(btn => {
        const icon = btn.querySelector('svg');
        const b = btn.getBoundingClientRect();
        const i = icon.getBoundingClientRect();
        return {
          left: i.left - b.left,
          right: b.right - i.right,
          top: i.top - b.top,
          bottom: b.bottom - i.bottom,
          icon: [i.width, i.height],
        };
      });

      // Иконка не должна «уезжать» из-за выравнивания по базовой линии текста.
      expect(Math.abs(offsets.left - offsets.right)).toBeLessThan(0.5);
      expect(Math.abs(offsets.top - offsets.bottom)).toBeLessThan(0.5);
      expect(offsets.icon).toEqual([16, 16]);
    }
  });

  for (const persists of [true, false]) {
    test(`перетаскивание: ${persists ? 'сохраняет порядок' : 'обнаруживает несохранённый порядок'}`, async ({
      page,
    }) => {
      await mockOmni(page);
      let stored = { ...COMBO_A, routes: { chat: { models: COMBO_A.models } } };
      const puts = [];
      await page.route('**/omniroute/api/combos/combo-a', async route => {
        if (route.request().method() === 'PUT') {
          const body = route.request().postDataJSON();
          puts.push(body);
          // OmniRoute отдаёт приоритет routes.chat из PUT над верхнеуровневым models.
          if (persists) {
            const models = body.routes?.chat?.models ?? body.models;
            stored = { ...stored, models, routes: { chat: { models } } };
          }
        }
        await route.fulfill({ json: stored });
      });
      await page.goto('/combo.html');
      await waitForBoot(page);
      const items = page.locator('#combo-models-list li');
      await expect(items).toHaveCount(3);
      await items.nth(2).dragTo(items.nth(0));
      await expect.poll(() => puts.length).toBe(1);
      expect(puts[0]).toEqual({ models: [COMBO_A.models[2], ...COMBO_A.models.slice(0, 2)] });
      if (persists) {
        await expect(page.getByText('Порядок сохранён', { exact: true })).toBeVisible();
        await page.reload();
        await expect(items.first()).toContainText('claude-sonnet');
      } else {
        await expect(page.getByText(/Не удалось сохранить порядок:/)).toBeVisible();
        await expect(page.getByText('Порядок сохранён', { exact: true })).toHaveCount(0);
        await expect(items.last()).toContainText('claude-sonnet');
      }
    });
  }
  test('бейдж тарифа берётся из каталога провайдера самой модели', async ({ page }) => {
    await mockOmni(page);
    await page.goto('/combo.html');
    await waitForBoot(page);

    const items = page.locator('#combo-models-list li');
    // gpt-4o-mini в combo идёт от OpenRouter и там free
    await expect(items.nth(1).locator('.badge')).toHaveText('free');
    // gpt-4o в том же combo — xKiro, там paid
    await expect(items.nth(0).locator('.badge')).toHaveText('paid');
    // Вес модели виден отдельным бейджем
    await expect(items.nth(2)).toContainText('w:2');
  });

  test('переключение combo показывает targets второй combo', async ({ page }) => {
    await mockOmni(page);
    await page.goto('/combo.html');
    await waitForBoot(page);

    await page.locator('#combo-select').selectOption('combo-b');
    const items = page.locator('#combo-models-list li');
    await expect(items).toHaveCount(1);
    await expect(items.nth(0)).toContainText('gpt-4o');
  });

  test('переключение сохраняет место списка и badge во время загрузки', async ({ page }) => {
    await mockOmni(page);
    await page.goto('/combo.html');
    await waitForBoot(page);
    const details = page.locator('#combo-details');
    await expect(page.locator('#combo-models-list li')).toHaveCount(3);
    const before = await details.boundingBox();
    let release;
    const responseReady = new Promise(resolve => {
      release = resolve;
    });
    await page.route('**/omniroute/api/combos/combo-b', async route => {
      await responseReady;
      await route.fulfill({ json: { ...COMBO_B, strategy: 'round-robin' } });
    });
    await page.locator('#combo-select').selectOption('combo-b');
    try {
      await expect(details).toHaveAttribute('aria-busy', 'true');
      await expect(details).not.toHaveAttribute('hidden');
      await expect(page.locator('#combo-models-list li')).toHaveCount(3);
      await expect(page.locator('#combo-status')).toBeEmpty();
      const during = await details.boundingBox();
      expect(during.y).toBeCloseTo(before.y, 1);
      expect(during.height).toBeCloseTo(before.height, 1);
    } finally {
      release();
    }
    await expect(details).toHaveAttribute('aria-busy', 'false');
    await expect(details).not.toHaveClass(/is-switching/);
    await expect(page.locator('#combo-models-list li')).toHaveCount(1);
    await expect(page.locator('#combo-strategy-badge')).toHaveText('round-robin');
  });

  test('выключение модели сохраняет её состояние в comboDisabled и PUT', async ({ page }) => {
    const configPuts = [];
    const omniPuts = [];
    await mockOmni(page, { puts: omniPuts, configPuts });
    await page.goto('/combo.html');
    await waitForBoot(page);

    const items = page.locator('#combo-models-list li');
    await items.nth(1).locator('.combo-switch').click();

    // Выключенная модель помечена и переезжает в конец списка
    const disabled = page.locator('#combo-models-list li').last();
    await expect(disabled).toHaveClass(/is-disabled/);
    await expect(disabled).toContainText('gpt-4o-mini');
    await expect(disabled.locator('.combo-switch')).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('#combo-targets-count')).toContainText('targets: 2');
    await expect(page.locator('#combo-targets-count')).toContainText('выключено: 1');

    await expect.poll(() => omniPuts.length).toBe(1);
    // Выключенная модель убирается из маршрута OmniRoute, её состояние
    // живёт в настройках панели (иначе включить обратно нечем — P1-6)
    const savedIds = omniPuts[0].models.map(m => m.model);
    expect(savedIds).toEqual(['gpt-4o', 'claude-sonnet']);

    const disabledPut = configPuts.find(p => 'comboDisabled' in p);
    expect(disabledPut, 'comboDisabled должен уехать на сервер').toBeTruthy();
    const savedDisabled = JSON.parse(disabledPut.comboDisabled);
    expect(Object.keys(savedDisabled)).toContain('combo-a');
    expect(JSON.stringify(savedDisabled['combo-a'])).toContain('gpt-4o-mini');
  });

  test('включение модели обратно возвращает её в маршрут', async ({ page }) => {
    const configPuts = [];
    const omniPuts = [];
    await mockOmni(page, { puts: omniPuts, configPuts });
    await page.goto('/combo.html');
    await waitForBoot(page);

    const items = page.locator('#combo-models-list li');
    await items.nth(2).locator('.combo-switch').click();
    const disabled = page.locator('#combo-models-list li').last();
    await expect(disabled).toHaveClass(/is-disabled/);
    await expect(disabled).toContainText('claude-sonnet');
    await expect.poll(() => omniPuts.length).toBe(1);
    expect(omniPuts[0].models.map(m => m.model)).not.toContain('claude-sonnet');

    await disabled.locator('.combo-switch').click();
    await expect(page.locator('#combo-models-list li').last()).not.toHaveClass(/is-disabled/);
    await expect.poll(() => omniPuts.length).toBe(2);
    expect(omniPuts[1].models.map(m => m.model)).toContain('claude-sonnet');

    // Список выключенных очищен — вернуть модель повторно не получится
    const lastPut = configPuts.filter(p => 'comboDisabled' in p).at(-1);
    expect(lastPut.comboDisabled).not.toContain('claude-sonnet');
  });

  test('ошибка при загрузке деталей combo показывается в статусе', async ({ page }) => {
    // Порядок регистрации важен: catch-all первым (см. mockOmni)
    await page.route('**/omniroute/**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [] }),
      })
    );
    await page.route('**/api/config', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(configResponse({ comboActive: 'combo-a' })),
      })
    );
    await page.route('**/api/coding-ratings', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ source: 'none', ratings: {} }),
      })
    );
    await page.route('**/api/providers/xkiro/models', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(XKIRO_MODELS),
      })
    );
    await page.route('**/api/providers/openrouter/models', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(OPENROUTER_MODELS),
      })
    );
    await page.route('**/omniroute/api/usage/call-logs*', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [] }),
      })
    );
    await page.route('**/omniroute/api/combos', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [COMBO_A] }),
      })
    );
    await page.route('**/omniroute/api/combos/combo-a', route =>
      route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'provider_error', message: 'OmniRoute недоступен' }),
      })
    );
    await page.goto('/combo.html');
    await waitForBoot(page);

    // Список combo виден, детали не загрузились — страница жива,
    // статус объясняет причину
    await expect(page.locator('#combo-select')).toHaveValue('combo-a');
    await expect(page.locator('#combo-status')).toContainText('OmniRoute');
    await expect(page.locator('#combo-models-list li')).toHaveCount(0);
  });

  test('пустой список combo показывает заглушку, а не пустую страницу', async ({ page }) => {
    await mockOmni(page, { combos: [] });
    await page.goto('/combo.html');
    await waitForBoot(page);

    await expect(page.locator('#combo-empty')).toBeVisible();
    await expect(page.locator('#combo-details')).toBeHidden();
  });

  test('ошибка загрузки combo не показывает заглушку «Нет combo»', async ({ page }) => {
    await mockOmni(page);
    await page.route('**/omniroute/api/combos', route =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'bad_request',
          message: 'Укажите OmniRoute URL в Настройках',
        }),
      })
    );
    await page.goto('/combo.html');
    await waitForBoot(page);

    await expect(page.locator('#combo-status')).toContainText('Ошибка загрузки списка combo');
    await expect(page.locator('#combo-empty')).toBeHidden();
  });
});
