/* ============================================================
   AI Panel — settings client: серверное хранилище как источник
   правды (SQLite, зашифровано AES-256-GCM).

   Секреты write-only: сервер их не возвращает (только булевы
   has*), а клиент после отправки очищает поля формы. Пустое
   значение секрета при сохранении означает «не изменять».
   При file:// используется пустой кеш и localStorage-фолбэки
   для чтения старых ключей.
   ============================================================ */

// Legacy localStorage-ключи: только чтение старых данных (file://
// и базы до перехода на серверное хранилище). Ничего нового туда
// не пишем.
const LS_KEY = 'aipanel.apikey';
const LS_XKIRO_KEY = 'aipanel.xkiro.key.v2';
const LS_OMNI_URL = 'aipanel.omni.url';

let vaultCache = null; // null = ещё не загружен, {} = пусто
let vaultLoaded = false;
let configPromise = null; // один общий запрос /api/config на загрузку страницы

/**
 * Единственный запрос GET /api/config на страницу: и vault, и список
 * провайдеров берутся из одного ответа (P3-6).
 */
function fetchConfig() {
  if (!configPromise) {
    configPromise = (async () => {
      try {
        const r = await fetch('/api/config');
        if (!r.ok) return null;
        return await r.json();
      } catch {
        return null;
      }
    })();
  }
  return configPromise;
}

export async function loadVault() {
  if (vaultLoaded) return vaultCache;
  if (location.protocol === 'file:') {
    vaultLoaded = true;
    vaultCache = {};
    return vaultCache;
  }
  const j = await fetchConfig();
  if (j) {
    vaultCache = j.data || {};
  } else {
    console.warn('[settings] /api/config недоступен — начинаю с пустых настроек');
    vaultCache = {};
  }
  vaultLoaded = true;
  return vaultCache;
}

/** Перечитать /api/config с сервера (после смены ключей) и обновить кеш. */
export async function reloadAppConfig() {
  if (location.protocol === 'file:') return null;
  configPromise = null;
  const j = await fetchConfig();
  if (j) {
    vaultCache = j.data || {};
    vaultLoaded = true;
  }
  return j;
}

export function vaultGet(key, fallback = '') {
  if (vaultCache && key in vaultCache) return vaultCache[key];
  return fallback;
}

/** Несекретная настройка, хранящаяся как JSON-строка (пороги, расписания).
 *  Возвращает null, если значения нет или оно разбирается как не-объект. */
export function vaultGetJson(key) {
  try {
    const raw = vaultGet(key, '');
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

// Отдельная запись одного ключа — для несекретных предпочтений UI
// (выбор провайдера, активная combo). Ошибки не глушим совсем:
// пишем в консоль, чтобы пропажу настройки можно было диагностировать.
export async function vaultSet(key, value) {
  const v = value == null ? '' : String(value);
  if (location.protocol === 'file:') return { ok: true };
  try {
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ [key]: v }),
    });
    if (!res.ok) {
      console.warn('[settings] не сохранился ключ «' + key + '»: HTTP ' + res.status);
      return { ok: false, status: res.status };
    }
    if (vaultCache) vaultCache[key] = v;
    return { ok: true };
  } catch {
    console.warn('[settings] не сохранился ключ «' + key + '»: нет доступа к API');
    return { ok: false, message: 'Нет доступа к API' };
  }
}

export async function vaultRemove(key) {
  return vaultSet(key, '');
}

/**
 * Батч-сохранение настроек одним PUT /api/config (сервер пишет
 * всё одной транзакцией хранилища). Не бросает исключений —
 * возвращает { ok, status?, error?, message? }, чтобы вызывающий
 * код показал ошибку пользователю.
 */
export async function saveSettings(entries) {
  if (location.protocol === 'file:') return { ok: true }; // некуда сохранять
  try {
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(entries),
    });
    if (!res.ok) {
      let payload = null;
      try {
        payload = await res.json();
      } catch {
        /* не JSON */
      }
      return {
        ok: false,
        status: res.status,
        error: payload && payload.error,
        message: (payload && payload.message) || 'HTTP ' + res.status,
      };
    }
    // Кеш обновляем после успешного ответа — vaultGet сразу видит новое
    for (const [k, v] of Object.entries(entries)) {
      if (vaultCache) vaultCache[k] = v;
    }
    return { ok: true };
  } catch {
    return { ok: false, message: 'Нет доступа к API — запустите node server.js' };
  }
}

/** GET /api/config: список провайдеров и несекретные поля. null — недоступен. */
export async function loadAppConfig() {
  if (location.protocol === 'file:') return null;
  return fetchConfig();
}

/* ---------- ключи провайдеров ---------- */

export function getKey() {
  if (vaultLoaded) return vaultGet('xkiroKey') || '';
  try {
    const v = localStorage.getItem(LS_XKIRO_KEY);
    if (v) return v.startsWith('enc:') ? atob(v.slice(4)) : v;
  } catch {
    /* нет localStorage */
  }
  try {
    return localStorage.getItem(LS_KEY) || '';
  } catch {
    return '';
  }
}
export function setKey(k) {
  vaultSet('xkiroKey', k);
}
export function removeKey() {
  vaultSet('xkiroKey', '');
}

export function getAgentRouterKey() {
  return vaultGet('agentrouterKey') || '';
}
// Числовой ID пользователя AgentRouter — второй фактор авторизации
// (заголовок New-Api-User); не секрет, но храним рядом с токеном
export function getAgentRouterUserId() {
  return vaultGet('agentrouterUserId') || '';
}

// Ключ OpenRouter — обслуживает и каталог моделей, и «Обновить рейтинг»
// на странице Модели (маршрут /api/coding-ratings/refresh берёт его сам)
export function getOpenRouterKey() {
  return vaultGet('openrouterKey') || '';
}
export function setOpenRouterKey(k) {
  vaultSet('openrouterKey', k);
}

// Ключ DeepSeek — каталог моделей и баланс аккаунта
export function getDeepSeekKey() {
  return vaultGet('deepseekKey') || '';
}
export function setDeepSeekKey(k) {
  vaultSet('deepseekKey', k);
}

// Ключ Selora (sk-gw-…) — обслуживает и каталог моделей, и статистику
export function getSeloraKey() {
  return vaultGet('seloraKey') || '';
}
export function setSeloraKey(k) {
  vaultSet('seloraKey', k);
}
export function getExperientialKey() {
  return vaultGet('experientialKey') || '';
}
export function setExperientialKey(k) {
  vaultSet('experientialKey', k);
}
export function getTokenHarborKey() {
  return vaultGet('tokenharborKey') || '';
}
export function setTokenHarborKey(k) {
  vaultSet('tokenharborKey', k);
}

// Ключ Tooken Club — каталог моделей OpenAI-совместимого gateway
export function getTookenclubKey() {
  return vaultGet('tookenclubKey') || '';
}
export function setTookenclubKey(k) {
  vaultSet('tookenclubKey', k);
}

// Сохранить ключ произвольного вшитого провайдера (экран «Нужен ключ»)
export function setProviderKey(id, key) {
  if (id === 'openrouter') return vaultSet('openrouterKey', key);
  if (id === 'deepseek') return vaultSet('deepseekKey', key);
  if (id === 'agentrouter') return vaultSet('agentrouterKey', key);
  if (id === 'selora') return vaultSet('seloraKey', key);
  if (id === 'experiential') return vaultSet('experientialKey', key);
  if (id === 'tokenharbor') return vaultSet('tokenharborKey', key);
  if (id === 'tookenclub') return vaultSet('tookenclubKey', key);
  return vaultSet('xkiroKey', key);
}

// Ключ провайдера статистики/моделей: у каждого своё поле в хранилище
// (xkiro — с legacy-фолбэками на localStorage для режима file://)
export function keyForProvider(id) {
  if (id === 'xkiro') return getKey();
  if (id === 'agentrouter') return getAgentRouterKey();
  if (id === 'openrouter') return getOpenRouterKey();
  if (id === 'deepseek') return getDeepSeekKey();
  if (id === 'selora') return getSeloraKey();
  if (id === 'experiential') return getExperientialKey();
  if (id === 'tokenharbor') return getTokenHarborKey();
  if (id === 'tookenclub') return getTookenclubKey();
  return '';
}

export function getOmniUrl() {
  return vaultLoaded
    ? vaultGet('omniUrl') || ''
    : (() => {
        try {
          return localStorage.getItem(LS_OMNI_URL) || '';
        } catch {
          return '';
        }
      })();
}

export function getAgRefreshToken() {
  return vaultGet('agRefreshToken') || '';
}

// Нормализация URL OmniRoute: убираем хвостовые слэши и лишние суффиксы
// (/v1, /v1/, /api), которые пользователь мог ввести по ошибке.
export function normalizeOmniUrl(url) {
  let u = String(url || '')
    .trim()
    .replace(/\/+$/, '');
  u = u.replace(/\/(v\d+|api)$/i, '');
  return u;
}

/** Список URL OmniRoute: omniUrls из хранилища + legacy omniUrl
 * (если не входит в список). Используется диалогом и кешем. */
export function getOmniUrls() {
  const list = normalizeOmniUrls(vaultGet('omniUrls') || '');
  const legacy = normalizeOmniUrl(getOmniUrl());
  if (legacy && !list.includes(legacy)) list.push(legacy);
  return list;
}

/** Нормализует многострочный/через запятую список URL: убирает
 * пустые строки и дубли, сохраняя порядок. */
export function normalizeOmniUrls(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || '').split(/[\n,]+/)) {
    const u = normalizeOmniUrl(part);
    if (!u) continue;
    const key = u.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
  }
  return out;
}
