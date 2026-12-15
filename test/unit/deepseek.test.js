'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { createDeepSeekProvider } = require('../../providers/deepseek');
const { json, startPanel } = require('../helpers');
const { createStore } = require('../../src/store');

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
