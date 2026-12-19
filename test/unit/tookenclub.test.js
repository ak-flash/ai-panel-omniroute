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

const ROUTES = {
  '/balance': { body: { balance: 7658716 } },
  '/usage': { body: { today_tokens: 12340 } },
  '/models': { body: MODELS },
};

test('tookenclub: getUsage читает /balance и отдаёт остаток токенов', async () => {
  const mock = await startTookenUpstream({ routes: ROUTES });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_tokens, 7658716);
    assert.equal(r.data.plan, 'токены');
    assert.equal(r.data.today_tokens, 12340);
    assert.deepEqual(r.data.windows, []);
    assert.equal(mock.seen[1].url, '/usage');
    assert.equal(mock.seen[0].url, '/balance');
    assert.equal(mock.seen[0].auth, 'Bearer sk-1');
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage без распознаваемого /balance считает модели', async () => {
  const mock = await startTookenUpstream({
    routes: { '/balance': { body: { unexpected: true } }, '/models': { body: MODELS } },
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet, undefined);
    assert.equal(r.data.models_count, 3);
    assert.equal(mock.seen[1].url, '/usage');
    assert.equal(mock.seen[2].url, '/models');
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage суммирует токены только за сегодня', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const mock = await startTookenUpstream({
    routes: {
      '/balance': { body: { balance: 7658716 } },
      '/usage': {
        body: {
          data: [
            { date: today, prompt_tokens: 1000, completion_tokens: 2340 },
            { date: '2020-01-01', total_tokens: 999999 },
          ],
        },
      },
    },
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 200);
    assert.equal(r.data.today_tokens, 3340);
  } finally {
    await mock.close();
  }
});

test('tookenclub: ошибка /usage не скрывает баланс', async () => {
  const mock = await startTookenUpstream({
    routes: {
      '/balance': { body: { balance: 7658716 } },
      '/usage': { code: 500, body: { error: 'temporary' } },
    },
  });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_tokens, 7658716);
    assert.equal(r.data.today_tokens, null);
  } finally {
    await mock.close();
  }
});

test('tookenclub: getUsage и getModels — 401', async () => {
  const mock = await startTookenUpstream({ routes: ROUTES });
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
  const mock = await startTookenUpstream({ routes: ROUTES });
  try {
    const p = createTookenClubProvider({ url: mock.url });
    const r = await p.getModels('sk-1');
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
  const r = await p.getUsage('sk-1');
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'provider_error');
});

test('tookenclub: usage/models через сервер, hasTookenclubKey в /api/config', async () => {
  const mock = await startTookenUpstream({ routes: ROUTES });
  const store = await createStore({ memory: true });
  await store.set('tookenclubKey', 'sk-store');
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
    assert.equal(usage.wallet.balance_tokens, 7658716);
    assert.equal(usage.today_tokens, 12340);
    const models = await (await fetch(panel.base + '/api/providers/tookenclub/models')).json();
    assert.equal(models.data[0].id, 'deepseek/deepseek-v4.1-flash-1017-uncensored');
    assert.equal(mock.seen[0].auth, 'Bearer sk-store');
  } finally {
    await panel.stop();
    await mock.close();
  }
});

test('tookenclub: пополнение скрывает расход за сегодня до конца суток', async () => {
  const routes = {
    '/balance': { body: { balance: 1000000 } },
    '/usage': { body: { today_tokens: 12340 } },
  };
  const mock = await startTookenUpstream({ routes });
  const store = await createStore({ memory: true });
  await store.set('tookenclubKey', 'sk-store');
  const panel = await startPanel({
    providers: [createTookenClubProvider({ url: mock.url })],
    store,
    env: { AIPANEL_USAGE_CACHE_MS: '0' },
  });
  try {
    let usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.wallet.balance_tokens, 1000000);
    assert.equal(usage.today_tokens, 12340);

    routes['/balance'].body = { balance: 2000000 };
    routes['/usage'].body = { today_tokens: 15000 };
    usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.wallet.balance_tokens, 2000000);
    assert.equal(usage.day_balance_tokens, 1000000);
    assert.equal(usage.today_tokens, null);
    assert.equal(usage.topped_up, true);

    const saved = JSON.parse(await store.get('tookenclubDayBalance'));
    assert.deepEqual(Object.values(saved.snapshots), [
      { balance_usd: 1000000, used_usd: null, topup: true },
    ]);
    assert.equal(JSON.stringify(saved).includes('sk-store'), false);

    routes['/balance'].body = { balance: 1500000 };
    usage = await (await fetch(panel.base + '/api/providers/tookenclub/usage')).json();
    assert.equal(usage.today_tokens, null);
    assert.equal(usage.topped_up, true);
  } finally {
    await panel.stop();
    await mock.close();
  }
});
