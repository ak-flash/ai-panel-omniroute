'use strict';

// ============================================================
// Tooken Club — OpenAI-совместимый gateway.
//
// Base URL: https://tooken.club/v1
//   GET  /models              — каталог моделей
//   POST /chat/completions    — чат
//   POST /responses           — Responses API
//   POST /messages            — Anthropic Messages
//   POST /images/generations  — генерация изображений
//   POST /images/edits        — редактирование изображений
//
// Баланс: GET /balance (формат ответа провайдер не документирует,
// поэтому поля разбираются терпимо). Если баланс недоступен, ключ
// проверяется каталогом моделей — карточка на главной показывает
// число моделей вместо суммы.
//
// Авторизация: Authorization: Bearer <ключ>.
// ============================================================

const { createProviderClient, bearerAuth } = require('../src/provider-client');
const { getDescriptor } = require('../src/provider-descriptors');

const descriptor = /** @type {import('../src/provider-descriptors').ProviderDescriptor} */ (
  getDescriptor('tookenclub')
);
const DEFAULT_NAME = descriptor.name;
const DEFAULT_URL = 'https://tooken.club/v1';
const REQUEST_TIMEOUT_MS = 20000;

const UNAUTHORIZED = {
  error: 'unauthorized',
  message: 'Tooken Club не принял ключ',
};

/** Список моделей из ответа OpenAI-совместимого каталога. */
function rowsFrom(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.data)) return data.data;
  return [];
}

/** Цена за 1M токенов из разных вариантов полей pricing. */
function perMillion(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Число из строки/числа; иначе null. */
function toNumber(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'string' ? parseFloat(value.replace(',', '.')) : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Баланс из ответа /balance в разных вариантах вложенности. */
function parseBalance(data) {
  const root =
    data &&
    typeof data === 'object' &&
    data.data &&
    typeof data.data === 'object' &&
    !Array.isArray(data.data)
      ? data.data
      : data && typeof data === 'object'
        ? data
        : {};
  const balance = toNumber(
    root.balance ??
      root.balance_usd ??
      root.available ??
      root.remaining ??
      root.amount ??
      root.credits ??
      root.total_balance
  );
  const currency =
    typeof (root.currency ?? root.currency_code) === 'string'
      ? String(root.currency ?? root.currency_code).trim() || null
      : null;
  return { balance, currency };
}

function createTookenClubProvider(config = {}) {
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
  const apiGet = (pathname, key = '') =>
    client.get(pathname, { credential: { key: key || apiKey } });

  async function getUsage(key = '') {
    const balanceResult = await apiGet('/balance', key);
    if (balanceResult.status === 401) return { status: 401, data: { ...UNAUTHORIZED } };
    if (balanceResult.status === 200) {
      const { balance, currency } = parseBalance(balanceResult.data);
      if (balance != null) {
        return {
          status: 200,
          data: {
            plan: currency,
            wallet: { balance_usd: balance, currency },
            windows: [],
          },
        };
      }
    }

    // Формат /balance неизвестен или эндпоинт недоступен — проверяем
    // ключ каталогом моделей и показываем число доступных моделей.
    const modelsResult = await apiGet('/models', key);
    if (modelsResult.status === 401) return { status: 401, data: { ...UNAUTHORIZED } };
    if (modelsResult.status !== 200) {
      return balanceResult.status !== 200 ? balanceResult : modelsResult;
    }
    return {
      status: 200,
      data: {
        plan: null,
        windows: [],
        models_count: rowsFrom(modelsResult.data).filter(
          model => model && typeof model.id === 'string' && model.id
        ).length,
      },
    };
  }

  async function getModels(key = '') {
    const result = await apiGet('/models', key);
    if (result.status === 401) return { status: 401, data: { ...UNAUTHORIZED } };
    if (result.status !== 200) return result;

    const models = rowsFrom(result.data)
      .filter(model => model && typeof model.id === 'string' && model.id)
      .map(model => {
        const pricing = model.pricing || {};
        const input = perMillion(
          pricing.input_per_1m ??
            pricing.prompt_per_1m ??
            (pricing.prompt != null ? Number(pricing.prompt) * 1e6 : NaN)
        );
        const output = perMillion(
          pricing.output_per_1m ??
            pricing.completion_per_1m ??
            (pricing.completion != null ? Number(pricing.completion) * 1e6 : NaN)
        );
        return {
          id: model.id,
          display_name: model.name || model.display_name || model.id,
          owned_by: model.owned_by,
          access_tier: /:free$/.test(model.id) ? 'free' : 'paid',
          context_length: model.context_length ?? model.context_window ?? null,
          pricing: { input, output },
        };
      });
    return { status: 200, data: { data: models } };
  }

  return {
    id: 'tookenclub',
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

module.exports = { createTookenClubProvider };
