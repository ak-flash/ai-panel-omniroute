// ============================================================
// Провайдер antigravity — квоты Google AI Pro (Claude через Google).
//
// Референс: Antigravity-Manager (src-tauri/src/modules/quota.rs).
// Эндпоинт Google internal API: POST /v1internal:fetchAvailableModels.
// Обязателен заголовок User-Agent вида «vscode/1.X.X (Antigravity/x)» —
// без него Google отвергает запрос.
//
// Токен Google OAuth здесь не хранится: его присылает server.js из
// памяти процесса (POST /api/settings/google-token). Ключей в env нет,
// адрес API вшит, config нужен тестам (подмена адреса на mock-upstream).
// ============================================================

const DEFAULT_NAME = 'Antigravity';
const DEFAULT_URL = 'https://cloudcode-pa.googleapis.com';

const { fetchJson } = require('../src/fetch-utils');
const { normalizeLog } = require('../src/file-logger');

// Требуемый User-Agent (Google отвергает запросы без него)
const USER_AGENT = 'vscode/1.96.0 (Antigravity/4.3.0)';

const REQUEST_TIMEOUT_MS = 15000;

/**
 * Создаёт адаптер провайдера antigravity.
 *
 * config:
 *   name — отображаемое имя
 *   url  — базовый адрес API (тесты подменяют на mock-upstream)
 */
function createAntigravityProvider(config = {}) {
  const name = config.name || DEFAULT_NAME;
  const upstream = String(config.url || DEFAULT_URL).replace(/\/+$/, '');
  // Диагностика сети/токенов в log из config (в CLI — файловый логгер);
  // по умолчанию — консоль (тесты, dev)
  const log = normalizeLog(config.log);
  const debug = config.debug === true;

  /** Один POST к указанному internal-методу Google. */
  async function callInternal(method, token, project) {
    const startedAt = Date.now();
    if (debug) {
      log.info(`[Antigravity] ${method}`, { project: project || '(none)' });
    }
    try {
      const { response, data } = await fetchJson(
        upstream + '/v1internal:' + method,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + token,
            'content-type': 'application/json',
            'user-agent': USER_AGENT,
          },
          body: JSON.stringify(project ? { project } : {}),
        },
        REQUEST_TIMEOUT_MS
      );
      if (debug) {
        log.info(`[Antigravity] ${method} → ${response.status} (${Date.now() - startedAt} ms)`);
      }
      return { status: response.status, body: data };
    } catch (err) {
      // Сеть / DNS / таймаут / не-JSON — наружу мапится в 502 (см. getQuota);
      // не-JSON при HTTP 200 тоже деградирует до provider_error
      const msg = err instanceof Error ? err.message : String(err);
      log(`[Antigravity] ${method}: ${msg}`);
      return { status: 0, body: null };
    }
  }

  const requestOnce = (token, project) => callInternal('fetchAvailableModels', token, project);

  /**
   * Внутренние/служебные id Google — не модели для пользователя
   * (примеры: tab_flash_lite_preview, chat_23310).
   */
  function isJunkModelId(id) {
    const s = String(id || '');
    if (/^tab_/.test(s)) return true;
    if (/^chat_\d+$/.test(s)) return true;
    return false;
  }

  /** Очищенный список моделей для карточек (без повторов по displayName). */
  function cleanModels(models) {
    const seen = new Set();
    const out = [];
    for (const [id, m] of Object.entries(models || {})) {
      const quota = m?.quotaInfo;
      if (!quota || m.disabled === true || isJunkModelId(id)) continue;

      // У исчерпанной квоты Google может опустить нулевой remainingFraction, оставив resetTime.
      const fraction = quota.remainingFraction ?? 0;
      const remainingFraction = Number.isFinite(fraction) ? fraction : null;
      const resetTime =
        typeof quota.resetTime === 'string' && Number.isFinite(Date.parse(quota.resetTime))
          ? quota.resetTime
          : null;
      // Проверяем до схлопывания дублей: у другого id с тем же именем может быть квота.
      if (!resetTime && (remainingFraction ?? 0) <= 0) continue;

      const displayName = m.displayName || id;
      // Google отдаёт одну модель под разными внутренними id — схлопываем
      const key = String(displayName).trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id,
        displayName,
        remainingFraction,
        resetTime,
        supportsThinking: Boolean(m.supportsThinking),
      });
    }
    return out;
  }

  /**
   * Запрос квот. token приходит из памяти сервера, project — из настроек.
   * Fallback: при 403 с project повторяем с пустым телом {} (как в референсе).
   *
   * Возвращает { status, data }: data — очищенный JSON для клиента либо
   * { error } по таблице ошибок из плана (п.4.1):
   *   401 → token_expired, 403 → project_required, 429 → rate_limited,
   *   сеть/таймаут → 502 provider_error.
   *
   * @param {{token?: string, project?: string}} [opts]
   */
  async function getQuota({ token, project } = {}) {
    let r = await requestOnce(token, project);

    if (r.status === 403 && project) {
      r = await requestOnce(token, '');
    }

    if (r.status === 200 && r.body) {
      return {
        status: 200,
        data: {
          models: cleanModels(r.body.models),
          deprecatedModelIds: r.body.deprecatedModelIds || {},
        },
      };
    }

    if (r.status === 401) return { status: 401, data: { error: 'token_expired' } };
    if (r.status === 403) return { status: 403, data: { error: 'project_required' } };
    if (r.status === 429) return { status: 429, data: { error: 'rate_limited' } };

    // 0 — сеть/таймаут; прочие коды Google — тоже как bad gateway
    return { status: 502, data: { error: 'provider_error' } };
  }

  /**
   * Групповые квоты (weekly + 5h окна) из retrieveUserQuotaSummary.
   * Опциональное расширение: любая ошибка → data:null — вызывающий код
   * просто опускает окна, не ломая основной ответ.
   *
   * Возвращает { status, data }: data.windows — по одной записи на окно
   * (минимальный remainingFraction среди моделей): { windowSize ('5h'|'weekly'),
   * remainingFraction, resetTime }.
   *
   * @param {{token?: string, project?: string}} [opts]
   */
  async function getQuotaSummary({ token, project } = {}) {
    const r = await callInternal('retrieveUserQuotaSummary', token, project);
    if (r.status !== 200 || !r.body || !Array.isArray(r.body.groups)) {
      return { status: r.status === 200 ? 502 : r.status, data: null };
    }

    // Агрегируем бакеты по windowSize: худший (минимальный) остаток
    const byWindow = new Map();
    for (const group of r.body.groups) {
      for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
        if (!bucket || !Number.isFinite(bucket.remainingFraction)) continue;
        const size =
          bucket.windowSize === 'WEEKLY'
            ? 'weekly'
            : bucket.windowSize === '5h'
              ? '5h'
              : String(bucket.windowSize || '').toLowerCase();
        const prev = byWindow.get(size);
        if (!prev || bucket.remainingFraction < prev.remainingFraction) {
          byWindow.set(size, {
            windowSize: size,
            remainingFraction: bucket.remainingFraction,
            resetTime: bucket.resetTime || null,
          });
        }
      }
    }

    return { status: 200, data: { windows: [...byWindow.values()] } };
  }

  return {
    id: 'antigravity',
    name,
    site: 'https://aistudio.google.com',
    upstream,
    getQuota,
    getQuotaSummary,
  };
}

module.exports = { createAntigravityProvider, USER_AGENT };
