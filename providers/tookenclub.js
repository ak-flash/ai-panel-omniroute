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
// Баланс: GET /balance, расход за сегодня: GET /usage (форматы
// ответов провайдер не документирует, поэтому поля разбираются
// терпимо). Если баланс недоступен, ключ проверяется каталогом
// моделей — карточка на главной показывает число моделей вместо
// остатка.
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

/** Остаток токенов из ответа /balance в разных вариантах вложенности. */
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
  return toNumber(
    root.balance ??
      root.tokens ??
      root.token_balance ??
      root.available ??
      root.remaining ??
      root.amount ??
      root.credits ??
      root.total_balance
  );
}

/** День из строки YYYY-MM-DD или timestamp, приведённый к UTC. */
function utcDay(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return match[0].slice(0, 10);
  }
  let ms;
  if (typeof value === 'number') {
    // Unix timestamp обычно приходит в секундах или миллисекундах.
    ms = value < 1e11 ? value * 1000 : value;
  } else {
    ms = Date.parse(String(value));
  }
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Складывает известные числовые поля одной записи usage. */
function tokensInRow(row, keys) {
  let total = 0;
  let found = false;
  for (const key of keys) {
    const value = toNumber(row[key]);
    if (value != null) {
      total += value;
      found = true;
    }
  }
  return found ? total : null;
}

/**
 * Извлекает суммарный расход токенов за сегодня из ответа /usage.
 * Поддерживает как уже агрегированное число, так и список записей
 * по времени/моделям; записи других дней не учитываются.
 */
function parseTodayUsage(data, today = utcDay(new Date())) {
  const containers = [
    data,
    data && data.data,
    data && data.usage,
    data && data.today,
    data && data.current_day,
  ];
  const aggregateKeys = [
    'today_tokens',
    'tokens_today',
    'today_usage_tokens',
    'tokens_used_today',
    'used_tokens_today',
    'tokens_used',
    'used_tokens',
    'total_tokens',
  ];
  for (const container of containers) {
    if (!container || typeof container !== 'object' || Array.isArray(container)) continue;
    const value = tokensInRow(container, aggregateKeys);
    if (value != null) return value;
    for (const parent of ['today', 'current_day']) {
      if (container[parent] && typeof container[parent] === 'object') {
        const nested = tokensInRow(container[parent], aggregateKeys);
        if (nested != null) return nested;
      }
    }
  }

  let rows = [];
  for (const container of containers) {
    if (Array.isArray(container)) {
      rows = container;
      break;
    }
    if (!container || typeof container !== 'object') continue;
    for (const key of ['usage', 'data', 'items', 'rows', 'records', 'history', 'daily']) {
      if (Array.isArray(container[key])) {
        rows = container[key];
        break;
      }
    }
    if (rows.length) break;
  }

  const dayKeys = ['date', 'day', 'created_at', 'timestamp', 'time', 'period_start', 'start_time'];
  const tokenKeys = [
    'total_tokens',
    'tokens_used',
    'used_tokens',
    'tokens',
    'input_tokens',
    'prompt_tokens',
    'output_tokens',
    'completion_tokens',
  ];
  let total = 0;
  let found = false;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const hasDay = dayKeys.some(key => utcDay(row[key]) === today);
    if (!hasDay) continue;
    const value = tokensInRow(row, tokenKeys);
    if (value != null) {
      total += value;
      found = true;
    }
  }
  return found ? total : null;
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
    let balance = null;
    if (balanceResult.status === 200) balance = parseBalance(balanceResult.data);

    // Баланс и расход независимы: ошибка /usage не скрывает баланс.
    // Если баланса нет, /models дополнительно подтверждает ключ.
    const needModels = balance == null;
    const [usageResult, modelsResult] = await Promise.all([
      apiGet('/usage', key),
      needModels ? apiGet('/models', key) : Promise.resolve(null),
    ]);
    if (usageResult.status === 401 || (modelsResult && modelsResult.status === 401)) {
      return { status: 401, data: { ...UNAUTHORIZED } };
    }
    const todayTokens = usageResult.status === 200 ? parseTodayUsage(usageResult.data) : null;

    if (balance != null) {
      return {
        status: 200,
        data: {
          plan: 'токены',
          wallet: { balance_tokens: balance },
          today_tokens: todayTokens,
          windows: [],
        },
      };
    }

    // Формат /balance неизвестен или эндпоинт недоступен — показываем
    // число доступных моделей, но сохраняем расход за сегодня.
    if (modelsResult && modelsResult.status === 200) {
      return {
        status: 200,
        data: {
          plan: null,
          windows: [],
          today_tokens: todayTokens,
          models_count: rowsFrom(modelsResult.data).filter(
            model => model && typeof model.id === 'string' && model.id
          ).length,
        },
      };
    }
    if (usageResult.status === 200 && todayTokens != null) {
      return { status: 200, data: { plan: 'токены', today_tokens: todayTokens, windows: [] } };
    }
    return balanceResult.status !== 200 ? balanceResult : usageResult;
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
