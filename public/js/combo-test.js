import { keyForProvider, getAgentRouterUserId } from './settings.js';

const MODEL_TEST_TIMEOUT_MS = 30000;

export function comboTestModelId(target) {
  if (target.modelId) return String(target.modelId);
  const raw = target._raw;
  if (raw && typeof raw === 'object') {
    if (raw.model) return String(raw.model);
    if (raw.modelId) return String(raw.modelId);
    if (raw.id) return String(raw.id);
  }
  return String(target.display || '');
}

function hasUsableContent(content) {
  if (typeof content === 'string') return content.trim() !== '';
  if (!Array.isArray(content)) return false;
  return content.some(part => {
    if (typeof part === 'string') return part.trim() !== '';
    if (!part || typeof part !== 'object') return false;
    return (
      (part.type === 'text' || part.type === 'output_text') &&
      typeof part.text === 'string' &&
      part.text.trim() !== ''
    );
  });
}

/** Мини-запрос к конкретной модели через OmniRoute: запас токенов
 * покрывает reasoning и видимый ответ. Возвращает время ответа или кидает ошибку. */
function providerFromModelId(modelId) {
  const slash = String(modelId).indexOf('/');
  return slash > 0 ? String(modelId).slice(0, slash).toLowerCase() : '';
}

/**
 * Каталоги Selora/AgentRouter/Token Harbor/Experiential Labs используют
 * локальные id моделей, тогда как combo и страница «Модели» могут хранить
 * общий id с префиксом провайдера (selora/foo, tokenharbor/foo).
 * Префикс нужно убрать только для прямого запроса этому провайдеру:
 * у OpenRouter есть собственные id вида «openrouter/auto», а у xKiro
 * слэш является частью настоящего model id.
 */
const LOCAL_MODEL_ID_PROVIDERS = new Set([
  'selora',
  'agentrouter',
  'tokenharbor',
  'experiential',
]);
function modelIdForProvider(modelId, providerId) {
  const value = String(modelId);
  const id = String(providerId).toLowerCase();
  const prefix = id + '/';
  if (LOCAL_MODEL_ID_PROVIDERS.has(id) && value.toLowerCase().startsWith(prefix)) {
    return value.slice(prefix.length);
  }
  return value;
}

const DIRECT_PROVIDER_IDS = new Set([
  'xkiro',
  'agentrouter',
  'openrouter',
  'selora',
  'experiential',
  'tokenharbor',
]);

function providerHeaders(providerId) {
  const headers = { 'content-type': 'application/json', 'X-OmniRoute-No-Cache': 'true' };
  const key = keyForProvider(providerId);
  if (key) {
    if (providerId === 'selora' || providerId === 'xkiro') headers['x-api-key'] = key;
    else headers.authorization = 'Bearer ' + key;
  }
  if (providerId === 'agentrouter') {
    const userId = getAgentRouterUserId();
    if (userId) headers['x-agentrouter-user-id'] = userId;
  }
  return headers;
}

export async function testComboModel(modelId, providerIdOverride = '', useProviderApi = false) {
  const startedAt = performance.now();
  const providerId = String(providerIdOverride || providerFromModelId(modelId)).toLowerCase();
  let response;
  try {
    const direct = useProviderApi && DIRECT_PROVIDER_IDS.has(providerId);
    const directUrl = direct
      ? '/proxy/' + encodeURIComponent(providerId) + '/v1/chat/completions'
      : '/omniroute/v1/chat/completions';
    response = await fetch(directUrl, {
      method: 'POST',
      headers: direct
        ? providerHeaders(providerId)
        : { 'content-type': 'application/json', 'X-OmniRoute-No-Cache': 'true' },
      body: JSON.stringify({
        model: direct ? modelIdForProvider(modelId, providerId) : modelId,
        messages: [{ role: 'user', content: 'Reply with exactly one word: pong' }],
        max_tokens: 4096,
        stream: false,
      }),
      signal: AbortSignal.timeout(MODEL_TEST_TIMEOUT_MS),
    });
  } catch (err) {
    const ms = Math.round(performance.now() - startedAt);
    const e = new Error(
      err && err.name === 'TimeoutError'
        ? 'таймаут ' + Math.round(MODEL_TEST_TIMEOUT_MS / 1000) + ' с'
        : 'нет ответа от OmniRoute'
    );
    e.ms = ms;
    throw e;
  }

  if (!response.ok) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      /* не JSON */
    }
    const detail =
      payload && ((payload.error && payload.error.message) || payload.message)
        ? payload.error.message || payload.message
        : 'HTTP ' + response.status;
    const e = new Error(detail);
    e.ms = Math.round(performance.now() - startedAt);
    throw e;
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    const e = new Error('OmniRoute вернул некорректный JSON');
    e.ms = Math.round(performance.now() - startedAt);
    throw e;
  }
  const choice = payload && Array.isArray(payload.choices) ? payload.choices[0] : null;
  if (!choice || !choice.message || !hasUsableContent(choice.message.content)) {
    const e = new Error('модель вернула пустой ответ');
    e.ms = Math.round(performance.now() - startedAt);
    throw e;
  }

  const latencyHeader = parseInt(response.headers.get('X-OmniRoute-Latency-Ms'), 10);
  const ms =
    Number.isFinite(latencyHeader) && latencyHeader > 0
      ? latencyHeader
      : Math.round(performance.now() - startedAt);
  return { ms, model: response.headers.get('X-OmniRoute-Model') || modelId };
}
