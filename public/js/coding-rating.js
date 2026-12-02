/* ============================================================
   AI Panel — рейтинг моделей для кодинга (только онлайн).

   Источник: Artificial Analysis Engineering Index via OpenRouter
   Benchmarks API (GET /api/v1/benchmarks?source=artificial-analysis
   &task_type=engineering; для моделей вне него — Intelligence Index).
   Эвристика удалена — показываются только модели, покрытые
   бенчмарком; остальные — «нет данных».
   ============================================================ */

import { normModelName, canonicalModelName, sortedModelName } from './model-match.js';

let _onlineMap = null;
let _onlineMeta = null;
/** @type {Map<string, object>|null} */
let _onlineCanonical = null;
/** @type {Map<string, object>|null} */
let _onlineSorted = null;

/**
 * Индекс для нечёткого сопоставления: Artificial Analysis присылает
 * слаги с датой и другим написанием версии, чем в каталогах
 * провайдеров («claude-opus-5.5-20260921» против «claude-opus-5-5»).
 * Собираем канонические ключи по значениям рейтинга, чтобы старый
 * кэш тоже начал матчиться без повторного обновления.
 * @param {Record<string, any>} ratings
 */
function buildOnlineIndex(ratings) {
  const canonical = new Map();
  const sorted = new Map();
  for (const [key, rating] of Object.entries(ratings || {})) {
    if (!rating || typeof rating.score !== 'number') continue;
    const names = [key];
    if (rating.modelPermaslug) {
      const slug = String(rating.modelPermaslug);
      names.push(slug);
      if (slug.includes('/')) {
        names.push(slug.split('/').pop());
        names.push(slug.split('/').slice(1).join('/'));
      }
    }
    if (rating.displayName) names.push(String(rating.displayName));
    for (const n of names) {
      const c = canonicalModelName(n);
      if (c && !canonical.has(c)) canonical.set(c, rating);
      const s = sortedModelName(n);
      if (s && !sorted.has(s)) sorted.set(s, rating);
    }
  }
  return { canonical, sorted };
}

/**
 * Установить онлайн-рейтинги, загруженные с /api/coding-ratings.
 * @param {object|null} data — { ratings, updatedAt, source, citation, sourceUrl }
 */
export function setOnlineRatings(data) {
  if (!data || typeof data.ratings !== 'object') {
    _onlineMap = null;
    _onlineMeta = null;
    _onlineCanonical = null;
    _onlineSorted = null;
    return;
  }
  _onlineMap = data.ratings;
  _onlineMeta = data;
  const index = buildOnlineIndex(data.ratings);
  _onlineCanonical = index.canonical;
  _onlineSorted = index.sorted;
}

export function getOnlineMeta() {
  return _onlineMeta;
}

/**
 * Пытается найти онлайн-оценку для модели по нескольким ключам:
 * полный id, bare-имя после '/', display_name. Сначала точное
 * совпадение, затем каноническая форма (без разделителей и даты),
 * затем форма без учёта порядка слов.
 * @returns {{ score, tier, reasons, source, displayName } | null}
 */
export function resolveOnlineRating(model) {
  if (!_onlineMap || !model || typeof model !== 'object') return null;
  const names = [];
  const id = model.id || '';
  const name = model.display_name || '';
  if (id) names.push(id);
  // bare после слэша
  if (id.includes('/')) {
    const bare = id.split('/').pop();
    if (bare && !names.includes(bare)) names.push(bare);
  }
  // без первого сегмента (провайдер OmniRoute)
  if (id.includes('/')) {
    const withoutFirst = id.split('/').slice(1).join('/');
    if (withoutFirst && !names.includes(withoutFirst)) names.push(withoutFirst);
  }
  if (name && !names.includes(name)) names.push(name);

  for (const n of names) {
    const hit = _onlineMap[normModelName(n)];
    if (hit && typeof hit.score === 'number') return hit;
  }
  for (const n of names) {
    const hit = _onlineCanonical && _onlineCanonical.get(canonicalModelName(n));
    if (hit) return hit;
  }
  for (const n of names) {
    const hit = _onlineSorted && _onlineSorted.get(sortedModelName(n));
    if (hit) return hit;
  }
  return null;
}

/**
 * Итоговый рейтинг — только онлайн. Если модель не покрыта
 * бенчмарком, возвращается «нет данных» (score:null, tier:'none').
 * @returns {{ score:number|null, tier:string, reasons:string[], source:'online'|'none', online:boolean, hasOnline:boolean }}
 */
export function codingRatingResolved(model) {
  const online = resolveOnlineRating(model);
  if (online) {
    return {
      score: online.score,
      tier: online.tier || (online.score >= 70 ? 'top' : online.score >= 40 ? 'good' : 'low'),
      reasons:
        Array.isArray(online.reasons) && online.reasons.length
          ? online.reasons
          : [online.source || 'онлайн-бенчмарк'],
      source: 'online',
      online: true,
      hasOnline: true,
      citation: online.citation || (_onlineMeta && _onlineMeta.citation) || '',
      sourceUrl: online.sourceUrl || (_onlineMeta && _onlineMeta.sourceUrl) || '',
      displayName: online.displayName || '',
    };
  }
  return {
    score: null,
    tier: 'none',
    reasons: ['нет онлайн-данных'],
    source: 'none',
    online: false,
    hasOnline: false,
    citation: (_onlineMeta && _onlineMeta.citation) || '',
    sourceUrl: (_onlineMeta && _onlineMeta.sourceUrl) || '',
    displayName: '',
  };
}

export function codingScoreResolved(model) {
  const r = codingRatingResolved(model);
  // null → -1 чтобы такие модели уходили вниз при сортировке desc
  return r.score == null ? -1 : r.score;
}

// Совместимость: старые импорты codingRating/codingScore теперь
// алиасы к онлайн-only версии (эвристика удалена).
export const codingRating = codingRatingResolved;
export const codingScore = codingScoreResolved;
