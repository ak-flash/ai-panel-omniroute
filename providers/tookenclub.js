'use strict';

// ============================================================
// Tooken Club — OpenAI-совместимый gateway (new-api).
//
// Base URL: https://tooken.club/v1
//   GET  /models              — каталог моделей
//   POST /chat/completions    — чат
//   POST /responses           — Responses API
//   POST /messages            — Anthropic Messages
//   POST /images/generations  — генерация изображений
//   POST /images/edits        — редактирование изображений
//
// Баланс и расход за сегодня (ключ, Authorization: Bearer <ключ>):
//   GET /v1/balance?currency=USD — баланс аккаунта в USD (включите
//                           «Просмотр баланса по API» у ключа);
//   GET /api/usage/token/ — остаток квоты ключа и (если разрешено)
//                           user_quota аккаунта;
//   GET /api/log/token    — последние записи журнала ключа: расход
//                           токенов за текущие сутки UTC считается как
//                           prompt_tokens + completion_tokens у записей
//                           consume (type = 2).
//
// Эндпоинты /api/... живут в корне сайта, а не под /v1, поэтому
// запросы к ним идут с base override.
// ============================================================

const { createProviderClient, bearerAuth } = require('../src/provider-client');
const { getDescriptor } = require('../src/provider-descriptors');

const descriptor = /** @type {import('../src/provider-descriptors').ProviderDescriptor} */ (
  getDescriptor('tookenclub')
);
const DEFAULT_NAME = descriptor.name;
const DEFAULT_URL = 'https://tooken.club/v1';
const REQUEST_TIMEOUT_MS = 20000;
const LOG_TYPE_CONSUME = 2;
// new-api: 500 000 единиц quota = $1 (500 × $0.002)
const QUOTA_PER_USD = 500000;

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

/** Объект из-под обёртки new-api { data: {...} }. */
function unwrapData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) return data.data;
  return data;
}

/**
 * Разбирает ответ /api/usage/token/.
 * Возвращает { balance, unlimited }:
 *   balance   — остаток в токенах (число) или null;
 *   unlimited — ключ без лимита (остаток ключа не определён).
 *
 * Для безлимитного ключа остаток ключа (total_available) смысла не имеет:
 * реальный баланс — это квота аккаунта (user_quota), и она приходит только
 * если на ключе включено «Allow querying user quota». Если её нет, баланс
 * неизвестен, но это не ошибка — карточка покажет «∞».
 */
function parseTokenUsage(data) {
  const root = unwrapData(data);
  const userQuota =
    root.user_quota && typeof root.user_quota === 'object' && !Array.isArray(root.user_quota)
      ? root.user_quota
      : null;
  const accountAvailable = userQuota ? toNumber(userQuota.total_available) : null;
  const unlimited = root.unlimited_quota === true;
  if (unlimited) return { balance: accountAvailable, unlimited: true };

  const available =
    accountAvailable ??
    toNumber(
      root.total_available ??
        root.remain_quota ??
        root.balance ??
        root.tokens ??
        root.token_balance ??
        root.remaining ??
        root.available ??
        root.amount ??
        root.credits ??
        root.total_balance
    );
  if (available != null) return { balance: available, unlimited: false };

  const granted = toNumber(root.total_granted);
  const used = toNumber(root.total_used);
  if (granted != null && used != null) {
    return { balance: Math.max(0, granted - used), unlimited: false };
  }
  return { balance: null, unlimited: false };
}

/**
 * Баланс аккаунта в деньгах из GET /v1/balance (нужно включить
 * «Просмотр баланса по API» в настройках ключа).
 * Возвращает USD-число или null, если ключ не имеет доступа
 * (403/404) или тело не содержит balance.
 */
function parseMoneyBalance(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const currency = String(data.currency || '').toUpperCase();
  const balance = toNumber(data.balance);
  if (balance == null) return null;
  if (currency && currency !== 'USD' && Number.isFinite(Number(data.usd_to_rub))) {
    const rate = Number(data.usd_to_rub);
    return rate > 0 ? balance / rate : null;
  }
  return balance;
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

/** Массив записей журнала из ответа /api/log/token. */
function logRows(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return null;
  if (Array.isArray(data.data)) return data.data;
  if (data.data && typeof data.data === 'object') {
    for (const key of ['items', 'rows', 'records']) {
      if (Array.isArray(data.data[key])) return data.data[key];
    }
  }
  return null;
}

/**
 * Суммарный расход токенов за сегодня из журнала /api/log/token.
 * Считаются только consume-записи (type = 2) за текущие сутки UTC;
 * топологии/ошибки и записи других дней пропускаются.
 */
function parseTodayTokenUsage(data, today = utcDay(new Date())) {
  const rows = logRows(data);
  if (!rows) return null;

  let total = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.type != null && Number(row.type) !== LOG_TYPE_CONSUME) continue;
    const day = utcDay(row.created_at ?? row.createdAt ?? row.timestamp ?? row.time);
    if (day !== today) continue;

    const prompt = toNumber(row.prompt_tokens);
    const completion = toNumber(row.completion_tokens);
    if (prompt != null || completion != null) {
      total += Math.max(0, prompt || 0) + Math.max(0, completion || 0);
      continue;
    }
    const fallback = toNumber(row.total_tokens ?? row.tokens);
    if (fallback != null) total += Math.max(0, fallback);
  }
  return total;
}

/**
 * Стоимость расхода за сегодня в USD по журналу /api/log/token.
 * new-api хранит quota в условных единицах: 500 000 единиц = $1,
 * поэтому стоимость записи = quota / 500 000. Записи без quota
 * пропускаются. Возвращает число или null, если журнала нет.
 */
function parseTodayCost(data, today = utcDay(new Date())) {
  const rows = logRows(data);
  if (!rows) return null;

  let total = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.type != null && Number(row.type) !== LOG_TYPE_CONSUME) continue;
    const day = utcDay(row.created_at ?? row.createdAt ?? row.timestamp ?? row.time);
    if (day !== today) continue;
    const quota = toNumber(row.quota);
    if (quota != null) total += Math.max(0, quota) / QUOTA_PER_USD;
  }
  return total;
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
  // /api/... находится в корне сайта: отбрасываем /v1 у базового URL
  const apiRoot = client.upstream.replace(/\/v1\/?$/, '');
  const apiRootGet = (pathname, key = '') =>
    client.get(pathname, {
      base: apiRoot,
      credential: { key: key || apiKey },
    });

  async function getUsage(key = '') {
    const [usageResult, logResult, balanceResult] = await Promise.all([
      apiRootGet('/api/usage/token/', key),
      apiRootGet('/api/log/token', key),
      apiGet('/balance?currency=USD', key),
    ]);
    if (usageResult.status === 401 || logResult.status === 401 || balanceResult.status === 401) {
      return { status: 401, data: { ...UNAUTHORIZED } };
    }
    if (usageResult.status !== 200) return usageResult;

    const { balance, unlimited } = parseTokenUsage(usageResult.data);
    const money = parseMoneyBalance(balanceResult.data);
    if (balance == null && !unlimited && money == null) {
      return {
        status: 502,
        data: {
          error: 'bad_response',
          message: 'В ответе /api/usage/token/ нет данных о балансе',
        },
      };
    }

    // Журнал может быть недоступен отдельно: баланс всё равно показываем.
    const todayTokens = logResult.status === 200 ? parseTodayTokenUsage(logResult.data) : null;
    const todayUsd = logResult.status === 200 ? parseTodayCost(logResult.data) : null;
    const wallet = unlimited
      ? { balance_tokens: balance, unlimited: true }
      : { balance_tokens: balance };
    if (money != null) wallet.balance_usd = money;
    return {
      status: 200,
      data: {
        plan: 'токены',
        wallet,
        today_tokens: todayTokens,
        today_balance_usd: todayUsd,
        windows: [],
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
