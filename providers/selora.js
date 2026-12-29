'use strict';

// ============================================================
// Провайдер Selora (selora.lol, «AI API Gateway») — фабрика адаптера.
//
// Окружение не используется: адрес API вшит (DEFAULT_URL), ключ
// всегда присылает клиент. config нужен тестам (подмена адреса на
// mock-upstream).
//
// Эндпоинты:
//   GET /v1/me          → профиль: план, кошелёк (credit_balance), окна (fallback)
//   GET /v1/me/balance  → кошелёк + usage_7d + weekly_window
//   GET /v1/me/windows  → окна расхода: session (5 ч) и week (168 ч)
//   GET /v1/models      → каталог моделей с ценами за 1M токенов
//
// Авторизация: x-api-key <sk-gw-…> (принимается и Bearer).
// Ответы нормализуются в формат панели (как у xKiro):
//   usage → { plan, wallet: { balance_usd, currency }, windows: [{ kind, … }] }
//   models → { data: [{ id, display_name, pricing: { input, output } }] }
//
// Тарификация: баланс кошелька Selora — в кредитах (1 кредит = 1 USD),
// поэтому кредиты кладутся в *числовое* поле balance_usd, а
// wallet.currency: 'credits' говорит фронтенду подписать их «cr», а не
// «$». Окна расхода (usedUsd/limitUsd) по-прежнему в USD и несут
// currency: 'USD'. Старые USD-поля остаются фолбэком.
// ============================================================

const { createProviderClient, apiKeyAuth } = require('../src/provider-client');
const { getDescriptor } = require('../src/provider-descriptors');

const descriptor = /** @type {import('../src/provider-descriptors').ProviderDescriptor} */ (
  getDescriptor('selora')
);
const DEFAULT_NAME = descriptor.name;
const DEFAULT_URL = 'https://api.selora.lol'; // вшит в фабрику — не выносится в настройки

// Таймаут запросов к API провайдера
const REQUEST_TIMEOUT_MS = 20000;

// Длительности окон Selora по умолчанию (если в ответе нет windowHours):
// короткое — 4-часовая сессия, длинное — скользящая неделя
const SHORT_WINDOW_SEC = 4 * 3600;
const LONG_WINDOW_SEC = 7 * 24 * 3600;

const UNAUTHORIZED = {
  error: 'unauthorized',
  message: 'Selora не принял ключ — проверьте его в Настройках → Провайдер → Selora',
};

/**
 * Создаёт адаптер провайдера Selora.
 *
 * config:
 *   name   — отображаемое имя
 *   url    — базовый адрес API (тесты подменяют на mock-upstream)
 *   apiKey — ключ адаптера; по умолчанию пуст — ключ присылает клиент
 *
 * Каждый метод возвращает { status, data }: код ответа upstream и
 * нормализованный JSON в формате панели. Ключ из аргумента
 * приоритетнее ключа из config.
 */
function createSeloraProvider(config = {}) {
  const name = config.name || DEFAULT_NAME;
  const apiKey = config.apiKey || '';

  const client = createProviderClient({
    // В логах — каноническое имя провайдера, а не подпись из config
    name: descriptor.name,
    upstream: config.url || DEFAULT_URL,
    auth: apiKeyAuth(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    log: config.log,
    debug: config.debug === true,
    fetchImpl: config.fetchImpl,
  });

  // Selora авторизует запросы заголовком x-api-key (Bearer тоже принимается)
  const authScheme = 'x-api-key';
  const buildHeaders = key => apiKeyAuth().buildHeaders({ key });

  const toNum = v => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  // Первое непустое поле из списка (окна приходят camelCase из
  // /v1/me/windows и snake_case из user.windows в /v1/me)
  const pick = (obj, fields) => {
    for (const f of fields) {
      const v = obj && obj[f];
      if (v != null && v !== '') return v;
    }
    return null;
  };

  /**
   * Сумма в кредитах или USD из поля, которое может быть числом,
   * строкой или объектом вида { amount, balance, usd, credits, value }.
   */
  const amountOf = v => {
    if (v == null || v === '') return null;
    if (typeof v === 'object') {
      // Набор кредитов может приходить словарём по типу: { plan: 12, topup: 3 }
      const inner = pick(v, ['amount', 'balance', 'usd', 'credits', 'value']);
      if (inner != null) return toNum(inner);
      const parts = Object.values(v).filter(x => x != null && x !== '' && typeof x !== 'object');
      if (!parts.length) return null;
      return parts.reduce((sum, x) => sum + toNum(x), 0);
    }
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  // Поля баланса кошелька: сначала USD-баланс, затем кредиты.
  // Реально /v1/me отдаёт wallet.balance (6.84 USD) и credit_balance (40).
  const BALANCE_FIELDS = [
    'balance',
    'balance_usd',
    'credit_balance',
    'credits',
    'credits_balance',
    'balance_credits',
    'available',
  ];

  // Время из ISO-строки или числа (секунды/миллисекунды Unix) → мс
  const parseTimeMs = raw => {
    if (raw == null || raw === '') return NaN;
    if (typeof raw === 'number') return raw < 1e11 ? raw * 1000 : raw;
    return Date.parse(String(raw));
  };

  /**
   * Окно расхода Selora → формат панели. Секунды до сброса берутся
   * из ближайшего восстановления quota creditPeriods[].recovery (как в
   * кабинете Selora), затем из resetsAt и только потом из resetsInMs.
   * Если API отдал общий recovery для нескольких периодов (например,
   * снятие hold по 5-часовому лимиту), неделя его игнорирует и берёт
   * свой resetsAt — иначе показывает чужой сброс. Длина окна — из
   * windowHours, если он есть (реально: 5 ч и 168 ч).
   */
  function normalizeWindow(raw, kind, windowSec, period, sharedRecovery) {
    const spent = pick(raw, ['usedCredits', 'used_credits', 'usedUsd', 'used_usd']);
    const cap = pick(raw, ['limitCredits', 'limit_credits', 'limitUsd', 'limit_usd']);
    const tokens = amountOf(
      pick(raw, ['tokensUsed', 'tokens_used', 'totalTokens', 'total_tokens'])
    );
    let resetsInSec = 0;
    let recoveryRaw = pick(period || {}, ['recovery', 'retry']);
    // Общий recovery (совпал с коротким окном) неделе не подходит
    if (kind === 'long' && sharedRecovery && parseTimeMs(recoveryRaw) === sharedRecovery) {
      recoveryRaw = null;
    }
    const at = parseTimeMs(recoveryRaw ?? pick(raw, ['resetsAt', 'resets_at']));
    if (Number.isFinite(at)) {
      resetsInSec = Math.max(0, Math.floor((at - Date.now()) / 1000));
    } else {
      const ms = pick(raw, ['resetsInMs', 'resets_in_ms']);
      if (ms != null) resetsInSec = Math.max(0, Math.floor(toNum(ms) / 1000));
    }
    const hours = toNum(pick(raw, ['windowHours', 'window_hours']));
    const spentNum = amountOf(spent);
    const capNum = raw.unlimited === true ? 0 : amountOf(cap);
    return {
      kind,
      spent_usd: spentNum == null ? 0 : spentNum,
      // limit "0" — окно без лимита: фронтенд не показывает процент
      cap_usd: capNum == null ? 0 : capNum,
      // Использование в токенах (если upstream их отдаёт)
      tokens,
      window_sec: hours > 0 ? Math.round(hours * 3600) : windowSec,
      resets_in_sec: resetsInSec,
      currency: 'USD',
    };
  }

  // GET /v1/me + /v1/me/balance + /v1/me/windows → статистика в формате панели
  async function getUsage(key = '') {
    const credential = { key: key || apiKey };
    const [meRes, balRes, winRes] = await Promise.all([
      client.get('/v1/me', { credential }),
      client.get('/v1/me/balance', { credential }),
      client.get('/v1/me/windows', { credential }),
    ]);

    // 401 от любого эндпоинта — ключ не принят
    if (meRes.status === 401 || balRes.status === 401 || winRes.status === 401) {
      return { status: 401, data: { ...UNAUTHORIZED } };
    }
    if (meRes.status !== 200) return meRes;

    const me = meRes.data && typeof meRes.data === 'object' ? meRes.data : {};
    const user = me.user && typeof me.user === 'object' ? me.user : {};
    const plan = me.plan && typeof me.plan === 'object' ? me.plan : {};
    const wallet = me.wallet && typeof me.wallet === 'object' ? me.wallet : {};

    // Баланс: /v1/me/balance (wallet) → кошелёк профиля → user.balance_usd
    const balBody =
      balRes.status === 200 && balRes.data && typeof balRes.data === 'object'
        ? balRes.data.data && typeof balRes.data.data === 'object'
          ? balRes.data.data
          : balRes.data
        : {};
    const balWallet =
      balBody.wallet && typeof balBody.wallet === 'object' ? balBody.wallet : balBody;
    const balanceRaw =
      amountOf(pick(balWallet, BALANCE_FIELDS)) ??
      amountOf(pick(wallet, BALANCE_FIELDS)) ??
      amountOf(user.balance_usd);
    // Баланс кошелька (wallet.balance) — деньги в USD; кредиты аллокации
    // (credit_balance) показываются отдельно, если пришли
    const creditsRaw =
      amountOf(pick(balWallet, ['credit_balance'])) ?? amountOf(pick(wallet, ['credit_balance']));

    // Подписка: plan_term (started_at/ends_at/duration_days) → поля плана
    // → пробный период. Отдаём дату окончания и оставшиеся дни/секунды.
    const term = me.plan_term && typeof me.plan_term === 'object' ? me.plan_term : {};
    const termEndsAt = pick(term, ['ends_at', 'endsAt']);
    const endsAtRaw = termEndsAt || pick(user, ['trial_until']);
    const endsAtMs = Date.parse(String(endsAtRaw || ''));
    const hasEndsAt = Number.isFinite(endsAtMs);
    const subscription = hasEndsAt
      ? {
          plan: term.plan_name || plan.name || user.plan_id || '',
          ends_at: new Date(endsAtMs).toISOString(),
          days_left: Math.max(0, Math.ceil((endsAtMs - Date.now()) / 86400000)),
          seconds_left: Math.max(0, Math.floor((endsAtMs - Date.now()) / 1000)),
          // Пробный период — только когда срок взят из trial_until, а не из plan_term
          trial: !termEndsAt && Boolean(user.trial_until),
        }
      : null;

    // Окна: приоритет — /v1/me/windows (использование/лимит/сброс);
    // 404 или сбой — фолбэк на окна из /v1/me/balance (session из
    // weekly_window нет, поэтому только неделя) или из профиля
    let sessionRaw;
    let weekRaw;
    let creditPeriods = [];
    if (winRes.status === 200) {
      const w = winRes.data && typeof winRes.data === 'object' ? winRes.data : {};
      // Окна могут лежать на верхнем уровне или внутри data
      const ww = w.data && typeof w.data === 'object' ? w.data : w;
      sessionRaw = ww.session || null;
      weekRaw = ww.week || null;
      creditPeriods = Array.isArray(ww.creditPeriods)
        ? ww.creditPeriods
        : Array.isArray(w.creditPeriods)
          ? w.creditPeriods
          : [];
    } else {
      const uw = user.windows && typeof user.windows === 'object' ? user.windows : {};
      sessionRaw = uw.session || null;
      weekRaw = uw.week || balBody.weekly_window || null;
    }

    // Период creditPeriods для окна ищем по длине окна в часах: он даёт
    // ближайшее восстановление (recovery). Если recovery одинаковый у
    // короткого и недельного периодов — это общий момент (например, hold),
    // и неделя по нему сброс не считает.
    const periodFor = raw => {
      const hours = toNum(pick(raw, ['windowHours', 'window_hours']));
      if (!(hours > 0)) return null;
      return creditPeriods.find(p => p && toNum(p.hours) === hours) || null;
    };
    const sessionPeriod = sessionRaw ? periodFor(sessionRaw) : null;
    const weekPeriod = weekRaw ? periodFor(weekRaw) : null;
    const sessionRecovery = parseTimeMs(pick(sessionPeriod || {}, ['recovery', 'retry']));
    const sharedRecovery = Number.isFinite(sessionRecovery) ? sessionRecovery : null;

    const windows = [];
    if (sessionRaw) {
      windows.push(normalizeWindow(sessionRaw, 'short', SHORT_WINDOW_SEC, sessionPeriod));
    }
    if (weekRaw) {
      windows.push(normalizeWindow(weekRaw, 'long', LONG_WINDOW_SEC, weekPeriod, sharedRecovery));
    }

    return {
      status: 200,
      data: {
        plan: plan.name || user.plan_id || '',
        // Баланс кошелька — деньги в USD (wallet.balance)
        wallet: { balance_usd: balanceRaw, currency: 'USD', credits: creditsRaw },
        // Подписка: до какого числа и сколько дней осталось
        subscription,
        // Расход за 7 дней из /v1/me/balance (если эндпоинт ответил)
        usage_7d:
          balBody.usage_7d && typeof balBody.usage_7d === 'object'
            ? {
                spend_usd: amountOf(balBody.usage_7d.spend_usd),
                requests: amountOf(balBody.usage_7d.requests),
                input_tokens: amountOf(balBody.usage_7d.input_tokens),
                output_tokens: amountOf(balBody.usage_7d.output_tokens),
                total_tokens: amountOf(balBody.usage_7d.total_tokens),
              }
            : null,
        windows,
        free_tokens: null,
      },
    };
  }

  // GET /v1/models → { models: […] } → каталог в формате панели
  async function getModels(key = '') {
    const { status, data } = await client.get('/v1/models', {
      credential: { key: key || apiKey },
    });
    if (status === 401) {
      return { status: 401, data: { ...UNAUTHORIZED } };
    }
    if (status !== 200) return { status, data };

    const raw = Array.isArray(data.models)
      ? data.models
      : Array.isArray(data.data)
        ? data.data
        : null;
    if (!raw) {
      return {
        status: 502,
        data: {
          error: 'bad_response',
          message: 'В ответе /v1/models нет списка моделей',
        },
      };
    }
    const models = raw
      .filter(m => m && typeof m.id === 'string' && m.id)
      .map(m => {
        const pricing = m.pricing || {};
        const input = Number(pricing.input_per_1m);
        const output = Number(pricing.output_per_1m);
        return {
          id: m.id,
          display_name: m.display_name || m.id,
          access_tier: 'paid',
          // У Selora нет поля контекста — только признак 1M-контекста
          context_length: m.supports_1m_context === true ? 1000000 : null,
          pricing: {
            input: Number.isFinite(input) && input > 0 ? input : null,
            output: Number.isFinite(output) && output > 0 ? output : null,
          },
        };
      });
    return { status: 200, data: { data: models } };
  }

  return {
    id: 'selora',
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

module.exports = { createSeloraProvider };
