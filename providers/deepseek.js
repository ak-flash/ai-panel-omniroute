'use strict';

// ============================================================
// Провайдер DeepSeek (platform.deepseek.com) — фабрика адаптера.
//
// Эндпоинты:
//   GET /user/balance → остаток средств (total_balance в валюте аккаунта)
//   GET /models       → каталог доступных моделей
//
// Авторизация: Authorization: Bearer <ключ>. Адрес API вшит в
// фабрику; ключ присылает клиент или маршрут /api/providers/…
// достаёт его из хранилища. config нужен тестам (mock-upstream).
// ============================================================

const { createProviderClient, bearerAuth } = require('../src/provider-client');
const { getDescriptor } = require('../src/provider-descriptors');

const descriptor = /** @type {import('../src/provider-descriptors').ProviderDescriptor} */ (
  getDescriptor('deepseek')
);
const DEFAULT_NAME = descriptor.name;
const DEFAULT_URL = 'https://api.deepseek.com';

// Таймаут запросов к API провайдера
const REQUEST_TIMEOUT_MS = 20000;

const UNAUTHORIZED = {
  error: 'unauthorized',
  message: 'DeepSeek не принял ключ — проверьте его в Настройках → Провайдер → DeepSeek',
};

/** @param {unknown} value @returns {number|null} */
function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Создаёт адаптер провайдера DeepSeek.
 *
 * config:
 *   name   — отображаемое имя
 *   url    — базовый адрес API (тесты подменяют на mock-upstream)
 *   apiKey — ключ адаптера; по умолчанию пуст — ключ присылает клиент
 *
 * Каждый метод возвращает { status, data }: код ответа upstream и
 * нормализованный JSON в формате панели (как у OpenRouter).
 */
function createDeepSeekProvider(config = {}) {
  const name = config.name || DEFAULT_NAME;
  const apiKey = config.apiKey || '';

  const client = createProviderClient({
    // В логах — каноническое имя провайдера, а не подпись из config
    name: descriptor.name,
    upstream: config.url || DEFAULT_URL,
    auth: bearerAuth(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    log: config.log,
    debug: config.debug === true,
    fetchImpl: config.fetchImpl,
  });

  const authScheme = 'authorization';
  const buildHeaders = key => bearerAuth().buildHeaders({ key });

  /** @param {string} pathname @param {string} [key] */
  const apiGet = (pathname, key = '') =>
    client.get(pathname, { credential: { key: key || apiKey } });

  // GET /user/balance → { is_available, balance_infos: [{ currency,
  // total_balance, granted_balance, topped_up_balance }] }
  async function getUsage(key = '') {
    const { status, data } = await apiGet('/user/balance', key);
    if (status === 401) return { status: 401, data: { ...UNAUTHORIZED } };
    if (status !== 200) return { status, data };

    const infos = Array.isArray(data && data.balance_infos) ? data.balance_infos : null;
    if (!infos) {
      return {
        status: 502,
        data: {
          error: 'bad_response',
          message: 'В ответе /user/balance нет данных о балансе',
        },
      };
    }

    // DeepSeek отдаёт строки баланса по валютам. Берём USD-запись,
    // если она есть, иначе первую — панель показывает только остаток
    // средств и подписывает его как USD (конверсии в API нет).
    const info = infos.find(i => i && String(i.currency).toUpperCase() === 'USD') || infos[0];
    return {
      status: 200,
      data: {
        plan: 'USD',
        wallet: { balance_usd: info && toNumber(info.total_balance) },
        windows: [], // окна расхода — только у xKiro
        requests: 0,
      },
    };
  }

  // GET /models → { data: [{ id, name, context_window, ... }] }
  async function getModels(key = '') {
    const { status, data } = await apiGet('/models', key);
    if (status === 401) return { status: 401, data: { ...UNAUTHORIZED } };
    if (status !== 200) return { status, data };

    const raw = Array.isArray(data && data.data) ? data.data : null;
    if (!raw) {
      return {
        status: 502,
        data: {
          error: 'bad_response',
          message: 'В ответе /models нет списка моделей',
        },
      };
    }
    const models = raw
      .filter(m => m && typeof m.id === 'string' && m.id)
      .map(m => ({
        id: m.id,
        display_name: m.name || m.display_name || m.id,
        access_tier: 'paid',
        context_length: m.context_window ?? m.context_length ?? null,
        // DeepSeek не отдаёт цены в /models — покажем прочерки
        pricing: { input: null, output: null },
      }));
    return { status: 200, data: { data: models } };
  }

  return {
    id: 'deepseek',
    name,
    site: descriptor.site,
    upstream: client.upstream,
    apiKey,
    authScheme,
    buildHeaders,
    getUsage,
    getModels,
  };
}

module.exports = { createDeepSeekProvider };
