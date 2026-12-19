'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { createDeepSeekProvider } = require('../../providers/deepseek');
const { json, startPanel } = require('../helpers');
const { createStore } = require('../../src/store');
const {
  createAgentRouterTracker,
  DEEPSEEK_DAY_BALANCE_KEY,
} = require('../../src/agentrouter-tracker');
const { fingerprint } = require('../../src/ttl-cache');

function startDeepSeekUpstream(opts = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const auth = req.headers['authorization'] || '';
    seen.push({ url: req.url, auth });
    if (!auth) return json(res, 401, { message: 'Not authenticated' });
    const route = opts.routes && opts.routes[req.url];
    if (route) return json(res, route.code || 200, route.body);
    return json(res, 404, { message: 'not_found' });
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

const ROUTES = {
  '/user/balance': {
    body: {
      is_available: true,
      balance_infos: [
        {
          currency: 'CNY',
          total_balance: '800.00',
          granted_balance: '10.00',
          topped_up_balance: '790.00',
        },
        {
          currency: 'USD',
          total_balance: '110.00',
          granted_balance: '10.00',
          topped_up_balance: '100.00',
        },
      ],
    },
  },
  '/models': {
    body: {
      data: [
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek-V4-Pro',
          context_window: 1048576,
        },
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', context_window: 1048576 },
      ],
    },
  },
};

test('deepseek: getUsage нормализует /user/balance в формат панели', async () => {
  const mock = await startDeepSeekUpstream({ routes: ROUTES });
  try {
    const p = createDeepSeekProvider({ url: mock.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_usd, 110); // USD предпочтительнее CNY
    assert.equal(r.data.plan, 'USD');
    assert.deepEqual(r.data.windows, []);
    assert.equal(mock.seen[0].auth, 'Bearer sk-1');
  } finally {
    await mock.close();
  }
});

test('deepseek: getUsage без USD-строки берёт первую запись balance_infos', async () => {
  const mock = await startDeepSeekUpstream({
    routes: {
      '/user/balance': {
        body: {
          balance_infos: [{ currency: 'CNY', total_balance: '800.00', granted_balance: '10.00' }],
        },
      },
    },
  });
  try {
    const p = createDeepSeekProvider({ url: mock.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 200);
    assert.equal(r.data.wallet.balance_usd, 800);
    assert.equal(r.data.plan, 'USD');
  } finally {
    await mock.close();
  }
});

test('deepseek: getUsage — 401 и bad_response', async () => {
  const mock = await startDeepSeekUpstream({ routes: ROUTES });
  try {
    const p = createDeepSeekProvider({ url: mock.url });
    const bad = await p.getUsage('');
    assert.equal(bad.status, 401);
    assert.equal(bad.data.error, 'unauthorized');
    assert.match(bad.data.message, /DeepSeek/);
  } finally {
    await mock.close();
  }

  const broken = await startDeepSeekUpstream({
    routes: { '/user/balance': { body: { is_available: true } } },
  });
  try {
    const p = createDeepSeekProvider({ url: broken.url });
    const r = await p.getUsage('sk-1');
    assert.equal(r.status, 502);
    assert.equal(r.data.error, 'bad_response');
  } finally {
    await broken.close();
  }
});

test('deepseek: getModels нормализует каталог', async () => {
  const mock = await startDeepSeekUpstream({ routes: ROUTES });
  try {
    const p = createDeepSeekProvider({ url: mock.url });
    const r = await p.getModels('sk-1');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.data, [
      {
        id: 'deepseek-v4-pro',
        display_name: 'DeepSeek-V4-Pro',
        access_tier: 'paid',
        context_length: 1048576,
        pricing: { input: null, output: null },
      },
      {
        id: 'deepseek-flash',
        display_name: 'DeepSeek-V4.1-Flash',
        access_tier: 'paid',
        context_length: 1048576,
        pricing: { input: null, output: null },
      },
    ]);
  } finally {
    await mock.close();
  }
});

test('deepseek: сеть недоступна → 502 provider_error', async () => {
  const p = createDeepSeekProvider({ url: 'http://127.0.0.1:1' });
  const r = await p.getUsage('sk-1');
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'provider_error');
});

test('deepseek: usage/models через сервер, hasDeepseekKey в /api/config', async () => {
  const mock = await startDeepSeekUpstream({ routes: ROUTES });
  const store = await createStore({ memory: true });
  await store.set('deepseekKey', 'sk-store');
  const panel = await startPanel({
    providers: [createDeepSeekProvider({ url: mock.url })],
    store,
  });
  try {
    const cfg = await (await fetch(panel.base + '/api/config')).json();
    assert.equal(cfg.data.hasDeepseekKey, true);
    assert.deepEqual(
      cfg.providers.map(p => p.id),
      ['deepseek']
    );
    const usage = await (await fetch(panel.base + '/api/providers/deepseek/usage')).json();
    assert.equal(usage.wallet.balance_usd, 110);
    const models = await (await fetch(panel.base + '/api/providers/deepseek/models')).json();
    assert.equal(models.data[0].id, 'deepseek-v4-pro');
    assert.equal(mock.seen[0].auth, 'Bearer sk-store');
  } finally {
    await panel.stop();
    await mock.close();
  }
});

test('deepseek: дневной снимок баланса без user_id считает расход и переживает перезапуск', async () => {
  const data = { deepseekKey: 'sk-day' };
  const store = {
    snapshot: async () => ({ ...data }),
    set: async (key, value) => {
      data[key] = value;
    },
  };
  let calls = 0;
  const provider = {
    getUsage: async () => {
      calls += 1;
      return { status: 200, data: { wallet: { balance_usd: 10 } } };
    },
  };
  const makeTracker = iso =>
    createAgentRouterTracker({
      getStore: async () => store,
      provider,
      getCredential: async () => null,
      storeKey: 'deepseekKey',
      userField: '',
      requireUserId: false,
      balanceKey: DEEPSEEK_DAY_BALANCE_KEY,
      now: () => new Date(iso),
    });

  const t = makeTracker('2026-09-25T12:00:00Z');
  assert.deepEqual(await t.recordUsage({ wallet: { balance_usd: 10 } }, 'sk-day', ''), {
    day_balance_usd: 10,
    today_usd: 0,
  });
  assert.deepEqual(await t.recordUsage({ wallet: { balance_usd: 8.5 } }, 'sk-day', ''), {
    day_balance_usd: 10,
    today_usd: 1.5,
  });
  assert.deepEqual(await t.recordUsage({ wallet: { balance_usd: 20 } }, 'sk-day', ''), {
    day_balance_usd: 10,
    today_usd: null,
    topped_up: true,
  });
  assert.equal(await t.recordUsage({ wallet: { balance_usd: 5 } }, '', ''), null);
  assert.equal(await t.recordUsage({ wallet: { balance_usd: null } }, 'sk-day', ''), null);

  const saved = JSON.parse(data.deepseekDayBalance);
  assert.equal(saved.date, '2026-09-25');
  assert.deepEqual(saved.snapshots[fingerprint('sk-day')], {
    balance_usd: 10,
    used_usd: null,
    topup: true,
  });
  assert.equal(data.deepseekDayBalance.includes('sk-day'), false);

  calls = 0;
  const restarted = makeTracker('2026-09-25T15:00:00Z');
  await restarted.start();
  restarted.stop();
  assert.equal(calls, 0);
  assert.equal(await restarted.getDayBalanceUsd(), 10);
  assert.deepEqual(await restarted.recordUsage({ wallet: { balance_usd: 9 } }, 'sk-day', ''), {
    day_balance_usd: 10,
    today_usd: null,
    topped_up: true,
  });

  const nextDay = makeTracker('2026-09-26T01:00:00Z');
  assert.equal(await nextDay.getDayBalanceUsd(), null);
  assert.deepEqual(await nextDay.recordUsage({ wallet: { balance_usd: 9 } }, 'sk-day', ''), {
    day_balance_usd: 9,
    today_usd: 0,
  });
});

test('deepseek: /usage добавляет дневной расход из снимка баланса', async () => {
  const routes = {
    '/user/balance': {
      body: {
        is_available: true,
        balance_infos: [{ currency: 'USD', total_balance: '10.00' }],
      },
    },
  };
  const mock = await startDeepSeekUpstream({ routes });
  const store = await createStore({ memory: true });
  await store.set('deepseekKey', 'sk-store');
  const panel = await startPanel({
    providers: [createDeepSeekProvider({ url: mock.url })],
    store,
    env: { AIPANEL_USAGE_CACHE_MS: '0' },
  });
  const setBalance = value => {
    routes['/user/balance'].body = {
      is_available: true,
      balance_infos: [{ currency: 'USD', total_balance: value }],
    };
  };
  try {
    let usage = await (await fetch(panel.base + '/api/providers/deepseek/usage')).json();
    assert.equal(usage.wallet.balance_usd, 10);
    assert.equal(usage.day_balance_usd, 10);
    assert.equal(usage.today_usd, 0);

    const saved = JSON.parse(await store.get('deepseekDayBalance'));
    assert.equal(saved.date, new Date().toISOString().slice(0, 10));
    assert.deepEqual(Object.values(saved.snapshots), [{ balance_usd: 10, used_usd: null }]);
    assert.equal(JSON.stringify(saved).includes('sk-store'), false);

    setBalance('8.50');
    usage = await (await fetch(panel.base + '/api/providers/deepseek/usage')).json();
    assert.equal(usage.wallet.balance_usd, 8.5);
    assert.equal(usage.day_balance_usd, 10);
    assert.equal(usage.today_usd, 1.5);

    setBalance('20.00');
    usage = await (await fetch(panel.base + '/api/providers/deepseek/usage')).json();
    assert.equal(usage.wallet.balance_usd, 20);
    assert.equal(usage.day_balance_usd, 10);
    assert.equal(usage.today_usd, null);
    assert.equal(usage.topped_up, true);
  } finally {
    await panel.stop();
    await mock.close();
  }
});
