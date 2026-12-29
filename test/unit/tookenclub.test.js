'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { createTookenClubProvider } = require('../../providers/tookenclub');
const { json, startPanel } = require('../helpers');
const { createStore } = require('../../src/store');

function startTookenUpstream(opts = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const auth = req.headers['authorization'] || '';
    seen.push({ url: req.url, auth });
    if (!auth) return json(res, 401, { error: 'unauthorized' });
    const route = opts.routes && opts.routes[req.url];
    if (route) return json(res, route.code || 200, route.body);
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

const MODELS = {
  data: [
    {
      id: 'deepseek/deepseek-v4.1-flash-1017-uncensored',
      name: 'DeepSeek V4.1 Flash 1017 Uncensored',
      context_length: 131072,
      pricing: { input_per_1m: 0.25, output_per_1m: 1.1 },
    },
    {
      id: 'gpt-6.3-astra',
      owned_by: 'openai',
      pricing: { prompt: 0.000001, completion: 0.000004 },
    },
    { id: 'free-model:free' },
  ],
};

const USAGE_TOKEN = {
  code: true,
  message: 'ok',
  data: {
    object: 'token_usage',
    name: 'test key',
    total_granted: 10000000,
    total_used: 2341284,
    total_available: 7658716,
    unlimited_quota: false,
    expires_at: 0,
    user_quota: {
      total_available: 9000000,
      total_used: 1000000,
    },
  },
};

const MONEY_BALANCE = {
  object: 'balance',
  balance: 4.30997,
  currency: 'USD',
  usd_to_rub: 81.904,
};

function logResponse() {
  const now = Math.floor(Date.now() / 1000);
  return {
    success: true,
    message: '',
    data: [
      {
        id: 4,
        created_at: now,
        type: 2,
        model_name: 'gpt-6.3-astra',
        quota: 123,
        prompt_tokens: 1000,
        completion_tokens: 2340,
      },
      {
        id: 3,
        created_at: now - 86400,
        type: 2,
        model_name: 'gpt-6.3-astra',
        quota: 999,
        prompt_tokens: 500,
        completion_tokens: 999999,
      },
      { id: 2, created_at: now, type: 1, quota: 5000000 },
      { id: 1, created_at: now, type: 5, quota: 100, prompt_tokens: 777 },
    ],
  };
}

function routes(overrides = {}) {
  return {
    '/api/usage/token/': { body: USAGE_TOKEN },
    '/api/log/token': { body: logResponse() },
    '/balance?currency=USD': { body: MONEY_BALANCE },
    '/models': { body: MODELS },
    ...overrides,
  };
}

test('tookenclub: getUsage читает /api/usage/token/ и /api/log/token', async () => {
  const mock = await startTookenUpstream({ routes: routes() });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    // user_quota аккаунта предпочтительнее остатка отдельного ключа
    assert.equal(r.data.wallet.balance_tokens, 9000000);
    assert.equal(r.data.plan, 'токены');
    assert.equal(r.data.today_tokens, 3340);
    assert.deepEqual(r.data.windows, []);
    assert.deepEqual(mock.seen.map(s => s.url).sort(), [
      '/api/log/token',
      '/api/usage/token/',
      '/balance?currency=USD',
    ]);
    assert.ok(mock.seen.every(s => s.auth === 'Bearer tc_live_1'));
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage берёт остаток ключа, если user_quota не пришёл', async () => {
  const usage = {
    ...USAGE_TOKEN,
    data: { ...USAGE_TOKEN.data },
  };
  delete usage.data.user_quota;
  const mock = await startTookenUpstream({
    routes: routes({
      '/api/usage/token/': { body: usage },
      '/api/log/token': { body: { success: true, message: '', data: [] } },
    }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_tokens, 7658716);
    assert.equal(r.data.today_tokens, 0);
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage считает только consume-записи за сегодня UTC', async () => {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    success: true,
    message: '',
    data: [
      { created_at: now, type: 2, prompt_tokens: '100', completion_tokens: '20' },
      { created_at: now - 86400, type: 2, prompt_tokens: 999999, completion_tokens: 1 },
      { created_at: now, type: 1, prompt_tokens: 5000, completion_tokens: 0 },
      { created_at: now, type: 5, prompt_tokens: 777, completion_tokens: 0 },
    ],
  };
  const mock = await startTookenUpstream({
    routes: routes({ '/api/log/token': { body } }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.today_tokens, 120);
  } finally {
    await mock.close();
  }
});

test('tookenclub: безлимитный ключ без user_quota не ошибка — баланс «∞»', async () => {
  const usage = {
    code: true,
    message: 'ok',
    data: {
      object: 'token_usage',
      name: 'unlimited key',
      total_granted: 2341284,
      total_used: 2341284,
      total_available: 0,
      unlimited_quota: true,
      expires_at: 0,
    },
  };
  const mock = await startTookenUpstream({
    routes: routes({ '/api/usage/token/': { body: usage } }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.unlimited, true);
    assert.equal(r.data.wallet.balance_tokens, null);
    assert.equal(r.data.today_tokens, 3340);
  } finally {
    await mock.close();
  }
});

test('tookenclub: безлимитный ключ с user_quota показывает баланс аккаунта', async () => {
  const usage = {
    code: true,
    message: 'ok',
    data: {
      object: 'token_usage',
      name: 'unlimited key',
      total_granted: 2341284,
      total_used: 2341284,
      total_available: 0,
      unlimited_quota: true,
      expires_at: 0,
      user_quota: { total_available: 5000000, total_used: 1000000 },
    },
  };
  const mock = await startTookenUpstream({
    routes: routes({ '/api/usage/token/': { body: usage } }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.unlimited, true);
    assert.equal(r.data.wallet.balance_tokens, 5000000);
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage добавляет баланс аккаунта в USD из /v1/balance', async () => {
  const mock = await startTookenUpstream({ routes: routes() });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_usd, 4.30997);
    assert.equal(r.data.wallet.balance_tokens, 9000000);
    assert.ok(
      mock.seen.some(s => s.url === '/balance?currency=USD'),
      'запрос /v1/balance?currency=USD не отправлен'
    );
  } finally {
    await mock.close();
  }
});

test('tookenclub: /v1/balance в рублях конвертируется в USD', async () => {
  const mock = await startTookenUpstream({
    routes: routes({
      '/balance?currency=USD': {
        body: { object: 'balance', balance: 353.00378288, currency: 'RUB', usd_to_rub: 81.904 },
      },
    }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.ok(
      Math.abs(r.data.wallet.balance_usd - 4.30997) < 1e-6,
      String(r.data.wallet.balance_usd)
    );
  } finally {
    await mock.close();
  }
});

test('tookenclub: ключ без доступа к /v1/balance — карточка работает без money-баланса', async () => {
  const mock = await startTookenUpstream({
    routes: routes({
      '/balance?currency=USD': { code: 403, body: { error: { type: 'insufficient_permission' } } },
    }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_usd, undefined);
    assert.equal(r.data.wallet.balance_tokens, 9000000);
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage без баланса возвращает bad_response, а не модели', async () => {
  const mock = await startTookenUpstream({
    routes: routes({
      '/api/usage/token/': { body: { code: true, data: { name: 'key' } } },
      '/balance?currency=USD': { body: {} },
    }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 502);
    assert.equal(r.data.error, 'bad_response');
    assert.match(r.data.message, /\/api\/usage\/token\//);
    assert.equal(r.data.models_count, undefined);
    assert.equal(
      mock.seen.some(s => s.url === '/models'),
      false
    );
  } finally {
    await mock.close();
  }
});

test('tookenclub: ошибка /api/log/token не скрывает баланс', async () => {
  const mock = await startTookenUpstream({
    routes: routes({ '/api/log/token': { code: 500, body: { error: 'temporary' } } }),
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('tc_live_1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_tokens, 9000000);
    assert.equal(r.data.today_tokens, null);
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage и getModels — 401', async () => {
  const mock = await startTookenUpstream({ routes: routes() });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    for (const call of [p.getUsage(''), p.getModels('')]) {
      const r = await call;
      assert.equal(r.status, 401);
      assert.equal(r.data.error, 'unauthorized');
      assert.match(r.data.message, /Tooken Club/);
    }
  } finally {
    await mock.close();
  }
});

test('tookenclub: getModels нормализует каталог и цены', async () => {
  const mock = await startTookenUpstream({ routes: routes() });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getModels('tc_live_1');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.data, [
      {
        id: 'deepseek/deepseek-v4.1-flash-1017-uncensored',
        display_name: 'DeepSeek V4.1 Flash 1017 Uncensored',
        owned_by: undefined,
        access_tier: 'paid',
        context_length: 131072,
        pricing: { input: 0.25, output: 1.1 },
      },
      {
        id: 'gpt-6.3-astra',
        display_name: 'gpt-6.3-astra',
        owned_by: 'openai',
        access_tier: 'paid',
        context_length: null,
        pricing: { input: 1, output: 4 },
      },
      {
        id: 'free-model:free',
        display_name: 'free-model:free',
        owned_by: undefined,
        access_tier: 'free',
        context_length: null,
        pricing: { input: null, output: null },
      },
    ]);
  } finally {
    await mock.close();
  }
});

test('tookenclub: сеть недоступна → 502 provider_error', async () => {
  const p = createTookenClubProvider({ url: 'http://127.0.0.1:1' });
  const r = await p.getUsage('tc_live_1');
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'provider_error');
});

test('tookenclub: usage/models через сервер, hasTookenclubKey в /api/config', async () => {
  const mock = await startTookenUpstream({ routes: routes() });
  const store = await createStore({ memory: true });
  await store.set('tookenclubKey', 'tc_live_store');
  const panel = await startPanel({
    providers: [createTookenClubProvider({ url: mock.url })],
    store,
  });
  try {
    const cfg = await (await fetch(panel.base + '/api/config')).json();
    assert.equal(cfg.data.hasTookenclubKey, true);
    assert.deepEqual(
      cfg.providers.map(p => p.id),
      ['tookenclub']
    );
    const usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.wallet.balance_tokens, 9000000);
    assert.equal(usage.wallet.balance_usd, 4.30997);
    // Первый запрос фиксирует снимок дня: расхода ещё нет
    assert.equal(usage.day_balance_usd, 4.30997);
    assert.equal(usage.today_usd, 0);
    // Токены и стоимость из журнала остаются для диагностики
    assert.equal(usage.today_tokens, 3340);
    assert.equal(usage.today_balance_usd, undefined);
    assert.equal(usage.models_count, undefined);
    const models = await (await fetch(panel.base + '/api/providers/tookenclub/models')).json();
    assert.equal(models.data[0].id, 'deepseek/deepseek-v4.1-flash-1017-uncensored');
    assert.equal(mock.seen[0].auth, 'Bearer tc_live_store');
  } finally {
    await panel.stop();
    await mock.close();
  }
});

test('tookenclub: /usage добавляет дневной расход в USD из снимка баланса', async () => {
  const routes = {
    '/api/usage/token/': { body: USAGE_TOKEN },
    '/api/log/token': { body: logResponse() },
    '/balance?currency=USD': { body: { ...MONEY_BALANCE } },
    '/models': { body: MODELS },
  };
  const mock = await startTookenUpstream({ routes });
  const store = await createStore({ memory: true });
  await store.set('tookenclubKey', 'tc_live_store');
  const panel = await startPanel({
    providers: [createTookenClubProvider({ url: mock.url })],
    store,
    env: { AIPANEL_USAGE_CACHE_MS: '0' },
  });
  const setBalance = balance => {
    routes['/balance?currency=USD'].body = { object: 'balance', balance, currency: 'USD' };
  };
  try {
    let usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.wallet.balance_usd, 4.30997);
    assert.equal(usage.day_balance_usd, 4.30997);
    assert.equal(usage.today_usd, 0);
    const saved = JSON.parse(await store.get('tookenclubDayBalance'));
    assert.equal(saved.date, new Date().toISOString().slice(0, 10));
    assert.equal(JSON.stringify(saved).includes('tc_live_store'), false);

    setBalance(4.1);
    usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.day_balance_usd, 4.30997);
    assert.ok(Math.abs(usage.today_usd - 0.20997) < 1e-6, String(usage.today_usd));

    // Пополнение не обнуляет уже потраченное за сутки
    setBalance(10);
    usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.ok(Math.abs(usage.today_usd - 0.20997) < 1e-6, String(usage.today_usd));

    setBalance(9.5);
    usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.ok(Math.abs(usage.today_usd - 0.70997) < 1e-6, String(usage.today_usd));
  } finally {
    await panel.stop();
    await mock.close();
  }
});

test('tookenclub: без /v1/balance расход за сегодня считается по журналу', async () => {
  const now = Math.floor(Date.now() / 1000);
  const mock = await startTookenUpstream({
    routes: routes({
      '/balance?currency=USD': { code: 403, body: { error: { type: 'insufficient_permission' } } },
      '/api/log/token': {
        body: {
          success: true,
          message: '',
          data: [
            {
              created_at: now,
              type: 2,
              quota: 250000,
              prompt_tokens: 1000,
              completion_tokens: 500,
            },
            { created_at: now - 86400, type: 2, quota: 999999 },
          ],
        },
      },
    }),
  });
  const store = await createStore({ memory: true });
  await store.set('tookenclubKey', 'tc_live_store');
  const panel = await startPanel({
    providers: [createTookenClubProvider({ url: mock.url })],
    store,
    env: { AIPANEL_USAGE_CACHE_MS: '0' },
  });
  try {
    const usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.wallet.balance_usd, undefined);
    assert.equal(usage.day_balance_usd, undefined);
    assert.equal(usage.today_usd, 0.5);
    assert.equal(usage.today_tokens, 1500);
  } finally {
    await panel.stop();
    await mock.close();
  }
});
