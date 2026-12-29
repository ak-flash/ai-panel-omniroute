'use strict';

// ============================================================
// Юнит-тесты фабрики адаптера Selora (providers/selora.js)
// против mock-upstream: /v1/me + /v1/me/balance + /v1/me/windows
// (баланс кредитов, окна расхода сессии 4 ч и недели),
// /v1/models (каталог без авторизации).
// Реальный API selora.lol не вызывается.
// ============================================================

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createSeloraProvider } = require('../../providers/selora');
const { json, getFreePort } = require('../helpers');

const CONFIG_KEY = 'sk-gw-config-123';

/** Профиль из GET /v1/me (план + кошелёк + срок подписки; окна — фолбэк). */
function meBody() {
  return {
    user: { id: 'u_1', plan_id: 'starter', balance_usd: 42.5 },
    plan: { name: 'Pro' },
    plan_term: {
      kind: 'paid',
      plan_name: 'Pro',
      started_at: new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString(),
      ends_at: new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString(),
      duration_days: 30,
    },
    wallet: { balance: '42.50', credit_balance: '160.00' },
  };
}

/** Кошелёк из GET /v1/me/balance: деньги в USD и расход за 7 дней. */
function balanceBody() {
  return {
    wallet: { balance: '42.50', credit_balance: '160.00' },
    usage_7d: {
      spend_usd: '12.5',
      requests: 40,
      input_tokens: '900000',
      output_tokens: '100000',
      total_tokens: '1000000',
    },
  };
}

/** Окна из GET /v1/me/windows: camelCase, сброс в ms и ISO-строкой. */
function windowsBody() {
  return {
    session: {
      usedUsd: 1.25,
      limitUsd: 5,
      resetsInMs: 7200000,
      windowHours: 5,
      enforced: true,
      exhausted: false,
    },
    week: {
      usedUsd: 18.4,
      limitUsd: 100,
      resetsAt: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
      windowHours: 168,
      enforced: true,
      exhausted: false,
    },
  };
}

/** Каталог из GET /v1/models: цены за 1M токенов строками. */
function modelsBody() {
  return {
    models: [
      {
        id: 'anthropic/claude-sonnet-4.6',
        display_name: 'Claude Sonnet 4.6',
        status: 'active',
        supports_1m_context: true,
        pricing: { input_per_1m: '0.25', output_per_1m: '1.25' },
      },
      {
        id: 'openai/gpt-6-astra',
        display_name: 'GPT-6 Astra',
        status: 'active',
        supports_1m_context: false,
        pricing: { input_per_1m: '0.5', output_per_1m: '1.5' },
      },
    ],
  };
}

/**
 * Mock upstream, похожий на API Selora (api.selora.lol).
 *
 * Маршруты:
 *   /v1/me         → профиль (под ключом)
 *   /v1/me/balance → баланс кредитов (под ключом)
 *   /v1/me/windows → окна расхода (под ключом)
 *   /v1/models     → каталог моделей (без авторизации — как у Selora)
 *   остальное      → 404
 *
 * Опции:
 *   requireKey — требовать x-api-key на /v1/me* (по умолчанию true)
 *   routes     — переопределить ответ по URL: { '/v1/me': { code, body, raw } }
 *
 * Возвращает { url, seen, close }: seen — лог запросов { url, key, accept }.
 */
function startSeloraUpstream(opts = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const key = req.headers['x-api-key'] || '';
    seen.push({ url: req.url, key, accept: req.headers['accept'] || '' });

    // Каталог моделей у Selora открыт; профиль и окна — под ключом
    if (!req.url.startsWith('/v1/models') && opts.requireKey !== false && !key) {
      return json(res, 401, { error: 'unauthorized', message: 'Invalid API key' });
    }

    const route = opts.routes && opts.routes[req.url];
    if (route) {
      if (route.raw !== undefined) {
        res.writeHead(route.code || 200, { 'content-type': route.contentType || 'text/plain' });
        return res.end(route.raw);
      }
      return json(res, route.code || 200, route.body);
    }

    if (req.url === '/v1/me') return json(res, 200, meBody());
    if (req.url === '/v1/me/balance') return json(res, 200, balanceBody());
    if (req.url === '/v1/me/windows') return json(res, 200, windowsBody());
    if (req.url === '/v1/models') return json(res, 200, modelsBody());
    return json(res, 404, { error: 'not_found' });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: 'http://127.0.0.1:' + server.address().port,
        seen,
        close: () =>
          new Promise(done => {
            server.closeIdleConnections();
            server.close(done);
          }),
      });
    });
  });
}

test('getUsage: /v1/me + /v1/me/balance + /v1/me/windows → план, баланс и окна (сессия/неделя)', async () => {
  const mock = await startSeloraUpstream();
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 200);
    assert.equal(data.plan, 'Pro');
    // Баланс кошелька — деньги в USD (wallet.balance), кредиты отдельно
    assert.equal(data.wallet.balance_usd, 42.5);
    assert.equal(data.wallet.currency, 'USD');
    assert.equal(data.wallet.credits, 160);
    assert.equal(data.free_tokens, null);

    // Подписка: дата окончания и сколько дней осталось
    assert.ok(data.subscription, 'subscription есть');
    assert.equal(data.subscription.plan, 'Pro');
    assert.equal(data.subscription.days_left, 20);
    assert.ok(data.subscription.seconds_left > 19 * 24 * 3600);

    // Расход за 7 дней: деньги и токены
    assert.equal(data.usage_7d.spend_usd, 12.5);
    assert.equal(data.usage_7d.total_tokens, 1000000);
    assert.equal(data.usage_7d.input_tokens, 900000);
    assert.equal(data.usage_7d.output_tokens, 100000);
    assert.equal(data.usage_7d.requests, 40);

    // Все запросы ушли с ключом из config
    const urls = mock.seen.map(r => r.url).sort();
    assert.deepEqual(urls, ['/v1/me', '/v1/me/balance', '/v1/me/windows']);
    assert.ok(mock.seen.every(r => r.key === CONFIG_KEY));

    // Короткое окно — 5-часовая сессия (windowHours)
    assert.equal(data.windows.length, 2);
    const [short, long] = data.windows;
    assert.equal(short.kind, 'short');
    assert.equal(short.spent_usd, 1.25);
    assert.equal(short.cap_usd, 5);
    assert.equal(short.window_sec, 5 * 3600);
    assert.equal(short.resets_in_sec, 7200);

    // Длинное — скользящая неделя; сброс из ISO-строки resetsAt
    assert.equal(long.kind, 'long');
    assert.equal(long.spent_usd, 18.4);
    assert.equal(long.cap_usd, 100);
    assert.equal(long.window_sec, 168 * 3600);
    // 3 дня с небольшим допуском на округление и ход времени в тесте
    assert.ok(long.resets_in_sec >= 3 * 24 * 3600 - 10, 'resets_in_sec: ' + long.resets_in_sec);
    assert.ok(long.resets_in_sec <= 3 * 24 * 3600);
  } finally {
    await mock.close();
  }
});

test('клиентский ключ приоритетнее ключа из config', async () => {
  const mock = await startSeloraUpstream();
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    await provider.getUsage('sk-gw-client-456');
    assert.ok(mock.seen.every(r => r.key === 'sk-gw-client-456'));
  } finally {
    await mock.close();
  }
});

test('реальная форма ответа Selora: баланс в USD, кредиты отдельно, окна и токены', async () => {
  const mock = await startSeloraUpstream({
    routes: {
      '/v1/me': {
        body: {
          user: {
            id: 'u_1',
            plan_id: 'lunar',
            status: 'trial',
            trial_until: new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString(),
          },
          plan: { id: 'lunar', name: 'Lunar', credits: 1680 },
          plan_term: {
            kind: 'paid',
            plan_name: 'Lunar',
            started_at: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(),
            ends_at: new Date(Date.now() + 335 * 24 * 3600 * 1000).toISOString(),
            duration_days: 365,
          },
          wallet: {
            balance: '6.84000000',
            credit_balance: '40.00000000',
            holds: '0',
            available: '40.000000',
            paygBalance: '0.00000000',
          },
        },
      },
      '/v1/me/balance': {
        body: {
          wallet: { balance: '6.84000000', credit_balance: '40.00000000' },
          usage_7d: {
            spend_usd: '89.96562618',
            requests: 1660,
            input_tokens: '90125306',
            output_tokens: '688888',
            total_tokens: '90814194',
          },
          weekly_window: {
            used_usd: '0.47914318',
            limit_usd: '9.2400000000000000',
            resets_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
          },
        },
      },
      '/v1/me/windows': {
        body: {
          // rolling-budget периоды: recovery (ближайшее восстановление) идёт
          // раньше полного сброса окна (full_at = resetsAt); API может
          // отдавать одинаковый recovery для всех периодов (снятие hold)
          creditPeriods: [
            {
              id: 'lunar',
              hours: 5,
              recovery: new Date(Date.now() + (2 * 3600 + 22 * 60) * 1000).toISOString(),
              full_at: new Date(Date.now() + (4 * 3600 + 58 * 60) * 1000).toISOString(),
            },
            {
              id: 'lunar',
              hours: 168,
              recovery: new Date(Date.now() + 4 * 24 * 3600 * 1000).toISOString(),
              full_at: new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString(),
            },
            {
              id: 'lunar',
              hours: 720,
              recovery: new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString(),
              full_at: new Date(Date.now() + 25 * 24 * 3600 * 1000).toISOString(),
            },
          ],
          session: {
            usedUsd: '0.47914318',
            limitUsd: '1.6500000000000000',
            resetsAt: new Date(Date.now() + (4 * 3600 + 58 * 60) * 1000).toISOString(),
            resetsInMs: 17880000,
            windowHours: 5,
            enforced: true,
            exhausted: false,
            unlimited: false,
          },
          week: {
            usedUsd: '0.47914318',
            limitUsd: '9.2400000000000000',
            resetsAt: new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString(),
            resetsInMs: 518400000,
            windowHours: 168,
            enforced: true,
            exhausted: false,
            unlimited: false,
          },
          planId: 'lunar',
        },
      },
    },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 200);
    assert.equal(data.plan, 'Lunar');
    // Баланс — деньги кошелька (wallet.balance = 6.84 USD), кредиты отдельно
    assert.equal(data.wallet.balance_usd, 6.84);
    assert.equal(data.wallet.currency, 'USD');
    assert.equal(data.wallet.credits, 40);
    // Подписка: окончание из plan_term, а не истёкший trial_until
    assert.equal(data.subscription.plan, 'Lunar');
    assert.equal(data.subscription.days_left, 335);
    assert.equal(data.subscription.trial, false);
    // Расход за 7 дней: деньги и токены
    assert.equal(data.usage_7d.spend_usd, 89.96562618);
    assert.equal(data.usage_7d.requests, 1660);
    assert.equal(data.usage_7d.total_tokens, 90814194);
    assert.equal(data.usage_7d.output_tokens, 688888);
    // Окна — в USD, длина из windowHours (5 ч и 168 ч)
    const [short, long] = data.windows;
    assert.equal(short.currency, 'USD');
    assert.equal(short.spent_usd, 0.47914318);
    assert.equal(short.cap_usd, 1.65);
    assert.equal(short.window_sec, 5 * 3600);
    // Сброс берётся из creditPeriods[].recovery (2 ч 22 мин), а не из
    // resetsAt/full_at (~4 ч 58 мин) и не из resetsInMs
    const expectedShortReset = 2 * 3600 + 22 * 60;
    assert.ok(
      short.resets_in_sec >= expectedShortReset - 10 && short.resets_in_sec <= expectedShortReset,
      'resets_in_sec: ' + short.resets_in_sec
    );
    assert.equal(long.currency, 'USD');
    assert.equal(long.cap_usd, 9.24);
    assert.equal(long.window_sec, 168 * 3600);
    // Неделя берёт свой recovery (4 дня, как в кабинете), а не полный
    // сброс resetsAt/full_at (6 дней) и не recovery короткого окна
    const expectedLongReset = 4 * 24 * 3600;
    assert.ok(
      long.resets_in_sec >= expectedLongReset - 10 && long.resets_in_sec <= expectedLongReset,
      'resets_in_sec: ' + long.resets_in_sec
    );
  } finally {
    await mock.close();
  }
});

test('общий recovery для всех периодов не подменяет сброс недельного окна', async () => {
  const sharedRecovery = new Date(Date.now() + (2 * 3600 + 22 * 60) * 1000).toISOString();
  const weekFullReset = new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString();
  const mock = await startSeloraUpstream({
    routes: {
      '/v1/me/windows': {
        body: {
          // API отдал одинаковый recovery всем периодам (например, снятие hold):
          // для недели это не её сброс, нужно брать resetsAt
          creditPeriods: [
            { id: 'lunar', hours: 5, recovery: sharedRecovery, full_at: sharedRecovery },
            { id: 'lunar', hours: 168, recovery: sharedRecovery, full_at: weekFullReset },
          ],
          session: {
            usedUsd: 1,
            limitUsd: 5,
            resetsAt: sharedRecovery,
            resetsInMs: 2 * 3600 * 1000,
            windowHours: 5,
          },
          week: {
            usedUsd: 6,
            limitUsd: 11.5,
            resetsAt: weekFullReset,
            resetsInMs: 6 * 24 * 3600 * 1000,
            windowHours: 168,
          },
        },
      },
    },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 200);
    const [short, long] = data.windows;
    const expectedShort = 2 * 3600 + 22 * 60;
    assert.ok(short.resets_in_sec >= expectedShort - 10 && short.resets_in_sec <= expectedShort);
    const expectedLong = 6 * 24 * 3600;
    assert.ok(
      long.resets_in_sec >= expectedLong - 10 && long.resets_in_sec <= expectedLong,
      'resets_in_sec: ' + long.resets_in_sec
    );
  } finally {
    await mock.close();
  }
});

test('фолбэк недели из /v1/me/balance, когда /v1/me/windows недоступен', async () => {
  const mock = await startSeloraUpstream({
    routes: {
      '/v1/me/windows': { code: 404, body: { error: 'not_found' } },
      '/v1/me/balance': {
        body: {
          wallet: { balance: '6.84000000' },
          weekly_window: {
            used_usd: '0.47914318',
            limit_usd: '9.2400000000000000',
            resets_at: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
          },
        },
      },
    },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 200);
    assert.equal(data.wallet.balance_usd, 6.84);
    // Сессии в /v1/me/balance нет — только неделя
    assert.equal(data.windows.length, 1);
    const [week] = data.windows;
    assert.equal(week.kind, 'long');
    assert.equal(week.spent_usd, 0.47914318);
    assert.equal(week.cap_usd, 9.24);
    assert.ok(week.resets_in_sec >= 3 * 24 * 3600 - 10);
  } finally {
    await mock.close();
  }
});

test('баланс: /v1/me/balance важнее профиля, объект-словарь суммируется', async () => {
  const mock = await startSeloraUpstream({
    routes: {
      '/v1/me/balance': { body: { data: { balance: { plan: 10, topup: 2.5 } } } },
      '/v1/me/windows': {
        body: {
          session: { used_credits: '0.5', limit_credits: '5', resets_in_ms: 1000 },
          week: { usedUsd: 3, limitUsd: 0 },
        },
      },
    },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 200);
    // Словарь по типам: { plan: 10, topup: 2.5 } → 12.5
    assert.equal(data.wallet.balance_usd, 12.5);
    const [short, long] = data.windows;
    // Новые поля кредитов (snake_case, строками)
    assert.equal(short.spent_usd, 0.5);
    assert.equal(short.cap_usd, 5);
    // Старые USD-поля всё ещё читаются
    assert.equal(long.spent_usd, 3);
    assert.equal(long.cap_usd, 0);
  } finally {
    await mock.close();
  }
});

test('фолбэк окон из профиля: /v1/me/windows 404 → user.windows (snake_case)', async () => {
  const mock = await startSeloraUpstream({
    routes: {
      '/v1/me/windows': { code: 404, body: { error: 'not_found' } },
      '/v1/me/balance': { code: 404, body: { error: 'not_found' } },
      '/v1/me': {
        body: {
          user: {
            plan_id: 'starter',
            balance_usd: 42.5,
            windows: {
              session: { used_usd: 2.5, limit_usd: 5, resets_in_ms: 3600000 },
              week: { used_usd: 20, limit_usd: 0 },
            },
          },
          wallet: { balance: '42.50' },
        },
      },
    },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 200);
    // Плана в теле нет — берётся plan_id из профиля
    assert.equal(data.plan, 'starter');
    const [short, long] = data.windows;
    assert.equal(short.kind, 'short');
    assert.equal(short.spent_usd, 2.5);
    assert.equal(short.cap_usd, 5);
    assert.equal(short.resets_in_sec, 3600);
    // limit_usd 0 — окно без лимита
    assert.equal(long.kind, 'long');
    assert.equal(long.cap_usd, 0);
  } finally {
    await mock.close();
  }
});

test('401 от /v1/me/windows — ключ не принят, хотя профиль отвечает 200', async () => {
  const mock = await startSeloraUpstream({
    routes: { '/v1/me/windows': { code: 401, body: { error: 'unauthorized' } } },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 401);
    assert.equal(data.error, 'unauthorized');
  } finally {
    await mock.close();
  }
});

test('getUsage без ключа → 401 unauthorized', async () => {
  const mock = await startSeloraUpstream();
  try {
    const provider = createSeloraProvider({ url: mock.url });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 401);
    assert.equal(data.error, 'unauthorized');
  } finally {
    await mock.close();
  }
});

test('getModels: цены за 1M → input/output, признак 1M-контекста', async () => {
  const mock = await startSeloraUpstream();
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getModels('sk-gw-models-789');
    assert.equal(status, 200);
    assert.equal(mock.seen[0].url, '/v1/models');
    assert.equal(mock.seen[0].key, 'sk-gw-models-789');

    const [sonnet, gpt] = data.data;
    assert.equal(sonnet.id, 'anthropic/claude-sonnet-4.6');
    assert.equal(sonnet.display_name, 'Claude Sonnet 4.6');
    assert.equal(sonnet.access_tier, 'paid');
    assert.equal(sonnet.context_length, 1000000);
    assert.equal(sonnet.pricing.input, 0.25);
    assert.equal(sonnet.pricing.output, 1.25);
    // Без supports_1m_context контекст неизвестен
    assert.equal(gpt.context_length, null);
    assert.equal(gpt.pricing.input, 0.5);
  } finally {
    await mock.close();
  }
});

test('getModels: каталог открыт без ключа', async () => {
  const mock = await startSeloraUpstream();
  try {
    const provider = createSeloraProvider({ url: mock.url });
    const { status, data } = await provider.getModels();
    assert.equal(status, 200);
    assert.equal(data.data.length, 2);
    assert.equal(mock.seen[0].key, '');
  } finally {
    await mock.close();
  }
});

test('getModels: в ответе нет списка моделей → 502 bad_response', async () => {
  const mock = await startSeloraUpstream({ routes: { '/v1/models': { body: { foo: 1 } } } });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getModels();
    assert.equal(status, 502);
    assert.equal(data.error, 'bad_response');
  } finally {
    await mock.close();
  }
});

test('не-JSON ответ профиля → 502 bad_response с диагнозом upstream', async () => {
  const mock = await startSeloraUpstream({
    routes: { '/v1/me': { raw: 'not-json{{' } },
  });
  try {
    const provider = createSeloraProvider({ url: mock.url, apiKey: CONFIG_KEY });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 502);
    assert.equal(data.error, 'bad_response');
    // В сообщении — HTTP-статус и content-type upstream
    assert.match(data.message, /HTTP 200, text\/plain/);
    // Запрос помечен как ожидающий JSON
    assert.equal(mock.seen[0].accept, 'application/json');
  } finally {
    await mock.close();
  }
});

test('ошибка сети → 502 provider_error', async () => {
  // Порт свободен: никто не слушает → connection refused
  const port = await getFreePort();
  const provider = createSeloraProvider({
    url: 'http://127.0.0.1:' + port,
    apiKey: CONFIG_KEY,
  });
  const { status, data } = await provider.getUsage();
  assert.equal(status, 502);
  assert.equal(data.error, 'provider_error');
});

test('не-JSON ответ логируется через log из config, а не в консоль', async () => {
  const warn = mock.method(console, 'warn');
  const logs = [];
  const mockUpstream = await startSeloraUpstream({
    routes: { '/v1/me': { raw: '<html>Request blocked by WAF</html>' } },
  });
  try {
    const provider = createSeloraProvider({
      url: mockUpstream.url,
      apiKey: CONFIG_KEY,
      log: (...args) => logs.push(args.join(' ')),
    });
    const { status, data } = await provider.getUsage();
    assert.equal(status, 502);
    assert.equal(data.error, 'bad_response');
    assert.match(logs[0], /\[Selora\] \/v1\/me: не-JSON ответ \(HTTP 200, text\/plain\):/);
    assert.match(logs[0], /Request blocked by WAF/);
    assert.equal(warn.mock.calls.filter(c => c.arguments.join(' ').includes('[Selora]')).length, 0);
  } finally {
    warn.mock.restore();
    await mockUpstream.close();
  }
});

test('конфигурация: имя по умолчанию, слэш в URL, схема авторизации', () => {
  assert.equal(createSeloraProvider({}).name, 'Selora');
  assert.equal(createSeloraProvider({ name: 'Custom' }).name, 'Custom');
  assert.equal(createSeloraProvider({ url: 'http://x/' }).upstream, 'http://x');
  assert.equal(createSeloraProvider({}).upstream, 'https://api.selora.lol');
  assert.equal(createSeloraProvider({}).authScheme, 'x-api-key');
  assert.deepEqual(createSeloraProvider({ apiKey: 'k' }).buildHeaders('k'), {
    'x-api-key': 'k',
  });
  assert.deepEqual(createSeloraProvider({}).buildHeaders(''), {});
});
