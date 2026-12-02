'use strict';

// Сопоставление модели из каталога провайдера с онлайн-рейтингом
// (public/js/coding-rating.js, ES-модуль — импортируется динамически).
// Artificial Analysis присылает слаги с датой и другим написанием
// версии, поэтому рейтинг должен находиться и для id вида
// «claude-opus-5-5», и для «anthropic/claude-opus-5.5».

const test = require('node:test');
const assert = require('node:assert/strict');

let setOnlineRatings;
let resolveOnlineRating;
let codingRatingResolved;
let codingScoreResolved;

function rating(score, slug, displayName) {
  return {
    score,
    tier: score >= 70 ? 'top' : score >= 40 ? 'good' : 'low',
    reasons: [`Artificial Analysis Engineering Index: ${score}/100`, displayName],
    source: 'artificial-analysis via openrouter',
    displayName,
    modelPermaslug: slug,
    citation: 'AA',
    sourceUrl: 'https://artificialanalysis.ai',
  };
}

const RATINGS = {
  'anthropic/claudeopus5.520260921': rating(
    65,
    'anthropic/claude-opus-5.5-20260921',
    'Claude Opus 5.5 (Max, Default Fallback)'
  ),
  'claudeopus5.520260921': rating(
    65,
    'anthropic/claude-opus-5.5-20260921',
    'Claude Opus 5.5 (Max, Default Fallback)'
  ),
  'anthropic/claudeopus520260723': rating(
    51,
    'anthropic/claude-opus-5-20260723',
    'Claude Opus 5 (Max)'
  ),
  'anthropic/claude45haiku20251001': rating(
    17,
    'anthropic/claude-4.5-haiku-20251001',
    'Claude 4.5 Haiku (Reasoning)'
  ),
  'anthropic/claudesonnet5.520260928': rating(
    59,
    'anthropic/claude-sonnet-5.5-20260928',
    'Claude Sonnet 5.5 (Max, Default Fallback)'
  ),
};

test.before(async () => {
  ({ setOnlineRatings, resolveOnlineRating, codingRatingResolved, codingScoreResolved } =
    await import('../../public/js/coding-rating.js'));
  setOnlineRatings({ source: 'artificial-analysis via openrouter', ratings: RATINGS });
});

test('точное совпадение по нормализованному ключу', () => {
  const hit = resolveOnlineRating({ id: 'claude-opus-5.5' });
  assert.equal(hit && hit.score, 65);
});

test('дефисы вместо точек и дата в слаге не мешают', () => {
  assert.equal(resolveOnlineRating({ id: 'claude-opus-5-5' }).score, 65);
  assert.equal(resolveOnlineRating({ id: 'Claude Opus 5.5' }).score, 65);
});

test('префикс провайдера и display_name учитываются', () => {
  assert.equal(resolveOnlineRating({ id: 'anthropic/claude-opus-5.5' }).score, 65);
  assert.equal(
    resolveOnlineRating({
      id: 'some-prefix/anthropic/claude-opus-5.5',
      display_name: 'Claude Opus 5.5 (Max, Default Fallback)',
    }).score,
    65
  );
});

test('версии не путаются: Opus 5 и Sonnet 5 не берут оценку 5.5', () => {
  assert.equal(resolveOnlineRating({ id: 'claude-opus-5' }).score, 51);
  assert.equal(resolveOnlineRating({ id: 'claude-sonnet-5' }), null);
  assert.equal(resolveOnlineRating({ id: 'claude-opus-4.8' }), null);
});

test('порядок слов в имени не важен (claude-haiku-4.5)', () => {
  assert.equal(resolveOnlineRating({ id: 'claude-haiku-4-5' }).score, 17);
  assert.equal(resolveOnlineRating({ id: 'anthropic/claude-haiku-4.5' }).score, 17);
});

test('codingRatingResolved и codingScoreResolved используют ту же оценку', () => {
  const r = codingRatingResolved({ id: 'claude-opus-5-5' });
  assert.equal(r.score, 65);
  assert.equal(r.tier, 'good');
  assert.equal(r.source, 'online');
  assert.equal(r.hasOnline, true);
  assert.equal(codingScoreResolved({ id: 'claude-opus-5-5' }), 65);

  const missing = codingRatingResolved({ id: 'unknown/model' });
  assert.equal(missing.score, null);
  assert.equal(missing.tier, 'none');
  assert.equal(codingScoreResolved({ id: 'unknown/model' }), -1);
});

test('пустой рейтинг — нет данных', () => {
  setOnlineRatings({ source: 'none', ratings: {} });
  assert.equal(resolveOnlineRating({ id: 'claude-opus-5-5' }), null);
  setOnlineRatings(null);
  assert.equal(resolveOnlineRating({ id: 'claude-opus-5-5' }), null);
});
