/* ============================================================
   AI Panel — страница «Статистика»: карточка провайдера с окнами
   расхода, баланс AgentRouter, квоты Antigravity (Google AI Pro)
   и первые модели маршрутов.
   ============================================================ */

import { session, PROVIDER_FALLBACK } from '../session.js';
import { $id, span, GAP, setIcon } from '../dom.js';
import { setStatus, touchUpdated } from '../topbar.js';
import { hideBanner } from '../banner.js';
import { providerRequest } from '../api.js';
import { markSuccess, markFailure, withRetry, failureReason } from '../page-state.js';
import { keyForProvider, vaultGetJson } from '../settings.js';
import { onEvent } from '../events.js';
import { start } from '../boot.js';
import { fmtUsd, compact, dur, num, pct, barClass } from '../formatters.js';
import { loadComboList, comboTargets } from '../combos.js';
import { createWalletCard } from '../cards/wallet-card.js';
import { initProviderCardSorting } from '../provider-card-sort.js';
import {
  loadAntigravityQuota,
  getQuota as getAntigravityQuota,
  tick as tickAntigravity,
} from '../cards/antigravity.js';
import { showToast } from '../toast.js';
import { renderRelease as renderAgentRouterRelease } from '../cards/agentrouter-release.js';
import { evaluateAll } from '../notifications.js';

// Статичные элементы страницы — доступны на момент eval модуля
const $cards = $id('cards');
const $statsProvider = $id('stats-provider');
const $setup = $id('setup');
const $planBadge = $id('plan-badge');
const $walletBalance = $id('wallet-balance');
const $walletHeld = $id('wallet-held');
const $shortCard = $id('card-short');
const $longCard = $id('card-long');
const $freeCard = $id('card-free');
const $live = $id('live');
const $experientialCard = $id('experiential-card');
const $statsRow = $cards ? $cards.querySelector('.stats-row') : null;
const $walletHead = $id('card-wallet');

function hasProviderKey(id) {
  return Boolean(keyForProvider(id)) || session.providers.some(p => p.id === id && p.hasKey);
}

const isActiveProvider = id => session.activeProvider.id === id;

function renderExperientialCard(data) {
  if (!$experientialCard) return;
  $experientialCard.hidden = false;
  const error = $id('experiential-error');
  if (error) error.hidden = true;
  const plan = $id('experiential-plan');
  const planLabel = data.plan ? String(data.plan).trim() : '';
  if (plan) {
    plan.textContent = planLabel.toUpperCase();
    plan.hidden = !planLabel;
  }
  const balance = $id('experiential-balance');
  if (balance) {
    const value = (data.wallet || {}).balance_usd;
    const number = typeof value === 'string' ? parseFloat(value) : value;
    balance.textContent = Number.isFinite(number) ? fmtUsd(number) : '—';
  }
  const usedValue = Number(data.today_usd);
  const hasUsed = Number.isFinite(usedValue) && usedValue > 0;
  const todayStat = $id('experiential-today-stat');
  if (todayStat) todayStat.hidden = !hasUsed;
  const used = $id('experiential-used');
  if (used) used.textContent = hasUsed ? fmtUsd(usedValue) : '—';
}

const loadExperientialCard = createWalletCard({
  id: 'experiential',
  name: 'Experiential Labs',
  cardId: 'experiential-card',
  errorId: 'experiential-error',
  errorPrefix: 'Не удалось получить статистику',
  hasKey: () => hasProviderKey('experiential'),
  isActive: () => isActiveProvider('experiential'),
  render: renderExperientialCard,
});

// Состояние страницы (локальное)
let usage = null;
let lastUsageRendered = false; // был ли хоть один успешный ответ usage
let fetchedAt = null;
let deadlineShort = null;
let deadlineLong = null;
let deadlineFree = null;
let agentRouterUsage = null; // последний ответ /api/providers/agentrouter/usage (для порогов)
let tokenHarborResetDeadline = null; // мс-дедлайн сброса Pass
let tokenHarborFreeResetDeadline = null; // мс-дедлайн free-моделей

// Множество id уведомлений, уже показанных в этой сессии — чтобы
// один и тот же тост не появлялся после каждой кнопки «Обновить».
// Дропается при перезагрузке страницы (сессия = текущий запуск).
const notified = new Set();

function checkNotifications() {
  const thresholds = vaultGetJson('notificationThresholds');
  if (!thresholds) return;
  const data = {
    xkiro: usage,
    agentrouter: agentRouterUsage,
    antigravity: getAntigravityQuota(),
  };
  for (const note of evaluateAll(data, thresholds)) {
    if (notified.has(note.id)) continue;
    notified.add(note.id);
    showToast(note.message, { type: note.level });
  }
}

// Бейдж имени провайдера в шапке карточки статистики. Активный провайдер
// выбирается в boot() по серверному activeProvider (или первый доступный).
function renderProviderLabel() {
  if (!$statsProvider) return;
  const p = session.activeProvider || PROVIDER_FALLBACK;
  const name = p.name || p.id;
  if (p.site) {
    $statsProvider.textContent = '';
    const a = document.createElement('a');
    a.className = 'provider-site-link';
    a.href = p.site;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = name;
    $statsProvider.appendChild(a);
  } else {
    $statsProvider.textContent = name;
  }
}

// Окна последнего ответа usage (используются setWindow)
let windowShort = null;
let windowLong = null;

function setWindow(kind, card) {
  const w = kind === 'short' ? windowShort : windowLong;
  if (!card || !w) {
    if (card) card.hidden = true;
    return;
  }

  const p = pct(w.spent_usd, w.cap_usd);
  document.getElementById(kind + '-pct').textContent = w.cap_usd ? Math.round(p) + '%' : '';

  card.querySelector('.stat-meta').textContent = dur(w.window_sec);
  card
    .querySelector('.stat-value')
    .replaceChildren(
      span('val-used', fmtUsd(w.spent_usd)),
      GAP(),
      span('val-sep', '/'),
      GAP(),
      span('val-limit', fmtUsd(w.cap_usd))
    );

  const bar = card.querySelector('.bar-fill');
  const progress = card.querySelector('[role="progressbar"]');
  bar.style.width = p + '%';
  if (progress) {
    progress.setAttribute('aria-valuenow', String(Math.round(p)));
    progress.setAttribute('aria-valuetext', `${fmtUsd(w.spent_usd)} из ${fmtUsd(w.cap_usd)}`);
  }
  bar.classList.remove('warn', 'danger');
  const cls = barClass(p);
  if (cls) bar.classList.add(cls);

  const deadline = fetchedAt + (w.resets_in_sec || 0) * 1000;
  if (kind === 'short') deadlineShort = deadline;
  else deadlineLong = deadline;

  tickWindow(kind);
}

function tickWindow(kind) {
  const el = document.getElementById(kind + '-reset');
  const deadline = kind === 'short' ? deadlineShort : deadlineLong;
  if (!el || !deadline) return;
  const remainSec = Math.floor((deadline - Date.now()) / 1000);
  el.textContent = remainSec <= 0 ? 'обновляется…' : dur(remainSec);
}

function tickFree() {
  const el = document.getElementById('free-reset');
  if (!el || !deadlineFree) return;
  const remainSec = Math.floor((deadlineFree - Date.now()) / 1000);
  el.textContent = remainSec <= 0 ? 'обновляется…' : dur(remainSec);
}

function renderFreeTokens(free) {
  if (!free || free.used_today == null) {
    if ($freeCard) $freeCard.hidden = true;
    return;
  }
  $freeCard.hidden = false;

  const used = num(free.used_today);
  const limit = free.limit_per_day == null ? null : num(free.limit_per_day);

  const usedPct = limit ? pct(used, limit) : 0;
  document.getElementById('free-pct').textContent = limit != null ? Math.round(usedPct) + '%' : '';
  document
    .getElementById('free-value')
    .replaceChildren(
      span('val-used', compact(used)),
      ...(limit == null
        ? []
        : [GAP(), span('val-sep', '/'), GAP(), span('val-limit', compact(limit))])
    );

  const bar = $freeCard.querySelector('.bar-fill');
  const progress = $freeCard.querySelector('[role="progressbar"]');
  bar.style.width = usedPct + '%';
  if (progress) {
    progress.setAttribute('aria-valuenow', String(Math.round(usedPct)));
    progress.setAttribute(
      'aria-valuetext',
      limit == null ? `${compact(used)} использовано` : `${compact(used)} из ${compact(limit)}`
    );
  }
  bar.classList.remove('warn', 'danger');
  const cls = barClass(usedPct);
  if (cls) bar.classList.add(cls);

  deadlineFree = fetchedAt + (free.resets_in_sec || 0) * 1000;
  if (!free.resets_in_sec) {
    const now = new Date();
    deadlineFree = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  }
  tickFree();
}

// Ширина карточки xKiro зависит от числа видимых окон. На free-тарифе
// остаётся только блок бесплатных токенов: во всю строку такая карточка
// не даёт поставить рядом карточку другого провайдера.
function syncStatsCardWidth() {
  if (!$cards) return;
  // Строка скрыта при ошибке загрузки — тогда ширина уже выставлена
  // renderUsageFailure, пересчитывать по невидимым блокам нечего
  if ($statsRow && $statsRow.hidden) return;
  const visibleStats = [...$cards.querySelectorAll('.stats-row > .stat')].filter(
    el => !el.hidden
  ).length;
  $cards.classList.toggle('provider-card-full', visibleStats >= 2);
  $cards.classList.toggle('provider-card-wide', visibleStats <= 1);
}

function usageErrorText(err) {
  return 'Не удалось получить статистику — ' + failureReason(err);
}

// Текст ошибки в теле карточки — для stale-случая, когда данные
// остаются на экране
function showUsageErrorText(err) {
  const $err = $id('cards-error');
  if (!$err) return;
  $err.textContent = usageErrorText(err);
  $err.hidden = false;
}

// Ошибка загрузки usage активного провайдера показывается в теле его
// карточки под именем провайдера, а блоки статистики прячутся: иначе
// остаётся пустая skeleton-строка на три блока без данных.
function renderUsageFailure(err) {
  if ($cards) {
    $cards.hidden = false;
    $cards.classList.remove('provider-card-full');
    $cards.classList.add('provider-card-wide', 'card-error');
  }
  if ($setup) $setup.hidden = true;
  if ($statsRow) $statsRow.hidden = true;
  if ($walletHead) $walletHead.hidden = true;
  if ($planBadge) $planBadge.hidden = true;
  showUsageErrorText(err);
}

function clearUsageFailure() {
  if ($statsRow) $statsRow.hidden = false;
  if ($walletHead) $walletHead.hidden = false;
  if ($planBadge) $planBadge.hidden = false;
  const $err = $id('cards-error');
  if ($err) {
    $err.hidden = true;
    $err.textContent = '';
  }
  if ($cards) $cards.classList.remove('card-error');
}

function renderUsage(data) {
  usage = data;
  lastUsageRendered = true;
  fetchedAt = Date.now();

  clearUsageFailure();

  $cards.hidden = false;
  $setup.hidden = true;

  $planBadge.textContent = data.plan ? String(data.plan).toUpperCase() : 'payg';

  const wallet = data.wallet || {};
  $walletBalance.textContent = fmtUsd(wallet.balance_usd);
  const held = num(wallet.held_usd);
  $walletHeld.textContent = held > 0 ? 'В холде: ' + fmtUsd(held) : '';

  // API отдаёт окна массивом объектов с полем kind: 'short' | 'long'
  const list = Array.isArray(data.windows) ? data.windows : [];
  const byKind = Object.fromEntries(list.map(w => [w.kind, w]));
  windowShort = byKind.short || null;
  windowLong = byKind.long || null;
  setWindow('short', $shortCard);
  setWindow('long', $longCard);

  renderFreeTokens(data.free_tokens);
  syncStatsCardWidth();

  setStatus('ok', '');
  touchUpdated();

  if ($live) {
    // Live-регион не должен повторно озвучивать баланс при каждом
    // обновлении страницы — только когда значение изменилось (P3-5)
    const announcement = 'Баланс ' + fmtUsd(wallet.balance_usd) + ', план ' + (data.plan || 'PAYG');
    if ($live.textContent !== announcement) $live.textContent = announcement;
  }
}

async function loadUsage() {
  setStatus('loading', 'Обновляю…');
  try {
    // Сетевые сбои и transient-статусы повторяем с backoff: временный
    // сбой провайдера не должен сразу показывать пользователю ошибку
    const data = await withRetry(() => providerRequest('usage'));
    renderUsage(data);
    checkNotifications();
    hideBanner();
    markSuccess();
    touchUpdated();
  } catch (err) {
    // Данные, загруженные раньше, помечаются как stale с временем
    // последнего успеха; без данных — причина в теле карточки
    markFailure(err, { banner: false });
    if (lastUsageRendered) showUsageErrorText(err);
    else renderUsageFailure(err);
  }
}

/* ---------- AgentRouter: карточка баланса на главной ---------- */

// Показываем карточку, только если у AgentRouter есть токен; когда в
// полосе статистики уже выбран AgentRouter — прячем (не дублируем)
function renderAgentRouterCard(data) {
  const $card = $id('ar-card');
  if (!$card) return;
  $card.hidden = false;
  const $err = $id('ar-error');
  if ($err) $err.hidden = true;

  const balance = $id('ar-balance');
  if (balance) balance.textContent = fmtUsd((data.wallet || {}).balance_usd);

  const group = $id('ar-group');
  const planLabel = data.plan ? String(data.plan).trim() : '';
  // У new-api группа по умолчанию называется "default" — такую надпись не показываем
  if (group) {
    const show = planLabel && planLabel.toLowerCase() !== 'default';
    group.textContent = show ? planLabel.toUpperCase() : '';
    group.hidden = !show;
  }

  const todayEl = $id('ar-today');

  const [todayUsd, dayBal, bal] = [
    data.today_usd,
    data.day_balance_usd,
    (data.wallet || {}).balance_usd,
  ].map(value =>
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : NaN
  );
  const hasDay = Number.isFinite(dayBal) && Number.isFinite(bal);
  const today = Object.hasOwn(data, 'today_usd')
    ? Number.isFinite(todayUsd) && todayUsd >= 0
      ? todayUsd
      : null
    : hasDay
      ? Math.max(0, dayBal - bal)
      : null;
  const hasToday = today !== null && today > 0;
  const todayStat = $id('ar-today-stat');
  if (todayStat) todayStat.hidden = !hasToday;
  if (todayEl) {
    todayEl.textContent = hasToday ? fmtUsd(today) : '—';
    todayEl.classList.toggle('val-used', hasToday);
  }
}

// Загрузчик карточки AgentRouter: при удаче кладём ответ в agentRouterUsage
// (пороги уведомлений), в любом случае пересчитываем строку высвобождения.
const loadAgentRouterCard = createWalletCard({
  id: 'agentrouter',
  name: 'AgentRouter',
  cardId: 'ar-card',
  errorId: 'ar-error',
  errorPrefix: 'Не удалось получить баланс',
  hasKey: () => hasProviderKey('agentrouter'),
  isActive: () => isActiveProvider('agentrouter'),
  render: renderAgentRouterCard,
  onLoaded: data => {
    agentRouterUsage = data;
    checkNotifications();
  },
  onSettled: () => renderAgentRouterRelease(),
});
/* ---------- OpenRouter: карточка баланса на главной ---------- */

function renderOpenRouterCard(data) {
  const $card = $id('or-card');
  if (!$card) return;
  $card.hidden = false;
  const $err = $id('or-error');
  if ($err) $err.hidden = true;

  const balance = $id('or-balance');
  if (balance) balance.textContent = fmtUsd((data.wallet || {}).balance_usd);

  const plan = $id('or-plan');
  const planLabel = data.plan ? String(data.plan).trim() : '';
  if (plan) {
    const show = planLabel && planLabel.toLowerCase() !== 'payg';
    plan.textContent = show ? planLabel.toUpperCase() : '';
    plan.hidden = !show;
  }

  const used = Number(data.today_usd);
  const hasUsed = Number.isFinite(used) && used > 0;
  const todayStat = $id('or-today-stat');
  if (todayStat) todayStat.hidden = !hasUsed;
  const usedEl = $id('or-used');
  if (usedEl) usedEl.textContent = hasUsed ? fmtUsd(used) : '—';
}

const loadOpenRouterCard = createWalletCard({
  id: 'openrouter',
  name: 'OpenRouter',
  cardId: 'or-card',
  errorId: 'or-error',
  errorPrefix: 'Не удалось получить баланс',
  hasKey: () => hasProviderKey('openrouter'),
  isActive: () => isActiveProvider('openrouter'),
  render: renderOpenRouterCard,
});

/* ---------- DeepSeek: карточка баланса на главной ---------- */

function renderDeepSeekCard(data) {
  const $card = $id('deepseek-card');
  if (!$card) return;
  $card.hidden = false;
  const $err = $id('deepseek-error');
  if ($err) $err.hidden = true;

  const balance = $id('deepseek-balance');
  if (balance) balance.textContent = fmtUsd((data.wallet || {}).balance_usd);

  const todayEl = $id('deepseek-today');
  const [todayUsd, dayBal, bal] = [
    data.today_usd,
    data.day_balance_usd,
    (data.wallet || {}).balance_usd,
  ].map(value =>
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : NaN
  );
  const hasDay = Number.isFinite(dayBal) && Number.isFinite(bal);
  const today = Object.hasOwn(data, 'today_usd')
    ? Number.isFinite(todayUsd) && todayUsd >= 0
      ? todayUsd
      : null
    : hasDay
      ? Math.max(0, dayBal - bal)
      : null;
  const hasToday = today !== null && today > 0;
  const todayStat = $id('deepseek-today-stat');
  if (todayStat) todayStat.hidden = !hasToday;
  if (todayEl) {
    todayEl.textContent = hasToday ? fmtUsd(today) : '—';
    todayEl.classList.toggle('val-used', hasToday);
  }
}

const loadDeepSeekCard = createWalletCard({
  id: 'deepseek',
  name: 'DeepSeek',
  cardId: 'deepseek-card',
  errorId: 'deepseek-error',
  errorPrefix: 'Не удалось получить баланс',
  hasKey: () => hasProviderKey('deepseek'),
  isActive: () => isActiveProvider('deepseek'),
  render: renderDeepSeekCard,
});

/* ---------- Tooken Club: баланс аккаунта и расход за сегодня ---------- */

/** Компактное число токенов: 12 340 → «12,34 тыс.» */
function formatTookenTokens(value) {
  return new Intl.NumberFormat('ru-RU', {
    notation: 'compact',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function renderTookenClubCard(data) {
  const $card = $id('tookenclub-card');
  if (!$card) return;
  $card.hidden = false;
  const $err = $id('tookenclub-error');
  if ($err) $err.hidden = true;

  // Баланс аккаунта приходит деньгами (GET /v1/balance?currency=USD).
  // Если доступ к балансу у ключа выключен, показываем квоту ключа.
  const wallet = data.wallet || {};
  const money = Number(wallet.balance_usd);
  const hasMoney = wallet.balance_usd != null && Number.isFinite(money);
  const rawTokens = wallet.balance_tokens != null ? Number(wallet.balance_tokens) : NaN;
  const hasTokens = Number.isFinite(rawTokens);
  const unlimited = Boolean(wallet.unlimited);
  const $balanceStat = $id('tookenclub-balance-stat');
  if ($balanceStat) $balanceStat.hidden = !(hasMoney || hasTokens || unlimited);
  const $balance = $id('tookenclub-balance');
  if ($balance) {
    $balance.textContent = hasMoney
      ? fmtUsd(money)
      : hasTokens
        ? formatTookenTokens(rawTokens)
        : unlimited
          ? '∞'
          : '—';
  }

  // «За сегодня»: расход в USD (снимок баланса на начало суток) и
  // токены по журналу запросов. Показываем то, что пришло.
  const rawTodayUsd = Number(data.today_usd);
  const hasTodayUsd = data.today_usd != null && Number.isFinite(rawTodayUsd) && rawTodayUsd > 0;
  const rawToday = Number(data.today_tokens);
  const hasTodayTokens = data.today_tokens != null && Number.isFinite(rawToday) && rawToday > 0;
  const $todayStat = $id('tookenclub-today-stat');
  if ($todayStat) $todayStat.hidden = !(hasTodayUsd || hasTodayTokens);
  if (hasTodayUsd || hasTodayTokens) {
    const $today = $id('tookenclub-today');
    if ($today) {
      const parts = [];
      if (hasTodayUsd) parts.push(fmtUsd(rawTodayUsd));
      if (hasTodayTokens) parts.push(formatTookenTokens(rawToday));
      $today.textContent = parts.join(' · ');
    }
  }
}

const loadTookenClubCard = createWalletCard({
  id: 'tookenclub',
  name: 'Tooken Club',
  cardId: 'tookenclub-card',
  errorPrefix: 'Не удалось получить данные Tooken Club',
  errorId: 'tookenclub-error',
  hasKey: () => hasProviderKey('tookenclub'),
  isActive: () => isActiveProvider('tookenclub'),
  render: renderTookenClubCard,
});

/* ---------- Selora: карточка баланса, подписки и окон на главной ---------- */

/** Дата окончания подписки полностью: «27 декабря 2027 г.» */
export function subscriptionDate(sub) {
  if (!sub || !sub.ends_at) return '';
  const d = new Date(sub.ends_at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Короткий текст подписки для подсказки: дни + дата окончания. */
export function subscriptionText(sub) {
  const date = subscriptionDate(sub);
  if (!date) return '';
  const days = Number(sub.days_left) || 0;
  const left = days <= 0 ? 'истекла' : 'осталось ' + days + ' дн';
  const trial = sub.trial ? ' (пробная)' : '';
  return 'Подписка' + trial + ': ' + left + ' · до ' + date;
}

function renderSeloraCard(data) {
  const $card = $id('selora-card');
  if (!$card) return;
  $card.hidden = false;
  const $err = $id('selora-error');
  if ($err) $err.hidden = true;

  const wallet = data.wallet || {};
  const balance = $id('selora-balance');
  if (balance) balance.textContent = fmtUsd(wallet.balance_usd);

  // Подписка: иконка календаря + число дней, дата окончания — в подсказке
  const subLine = $id('selora-sub');
  const sub = data.subscription;
  if (subLine) {
    const date = subscriptionDate(sub);
    if (date) {
      const days = Number(sub.days_left) || 0;
      const label = days <= 0 ? 'истекла' : days + ' дн';
      setIcon(subLine, 'calendar');
      subLine.append(document.createTextNode(label));
      subLine.title = subscriptionText(sub);
      subLine.setAttribute('aria-label', subscriptionText(sub));
      subLine.hidden = false;
    } else {
      subLine.hidden = true;
    }
  }

  const plan = $id('selora-plan');
  const planLabel = data.plan ? String(data.plan).trim() : '';
  if (plan) {
    plan.textContent = planLabel ? planLabel.toUpperCase() : '';
    plan.hidden = !planLabel;
  }

  // Окна: сессия (short) и неделя (long) — в USD
  const list = Array.isArray(data.windows) ? data.windows : [];
  const byKind = Object.fromEntries(list.map(w => [w.kind, w]));
  renderSeloraWindow(byKind.short, 'selora-session');
  renderSeloraWindow(byKind.long, 'selora-week');
}

const loadSeloraCard = createWalletCard({
  id: 'selora',
  name: 'Selora',
  cardId: 'selora-card',
  errorId: 'selora-error',
  errorPrefix: 'Не удалось получить статистику',
  hasKey: () => hasProviderKey('selora'),
  isActive: () => isActiveProvider('selora'),
  render: renderSeloraCard,
});

function renderSeloraWindow(w, prefix) {
  const $value = $id(prefix + '-value');
  if (!$value) return;
  if (!w) {
    $value.closest('.stat').hidden = true;
    return;
  }
  const $stat = $value.closest('.stat');
  $stat.hidden = false;

  const meta = $id(prefix + '-dur');
  if (meta) meta.textContent = dur(w.window_sec);

  // Использование: токены, если upstream их отдал, иначе потраченная сумма
  const tokens = Number(w.tokens);
  const hasTokens = Number.isFinite(tokens) && tokens > 0;
  $value.replaceChildren(
    span('val-used', hasTokens ? compact(tokens) : fmtUsd(w.spent_usd)),
    GAP(),
    span('val-sep', '/'),
    GAP(),
    span('val-limit', w.cap_usd ? fmtUsd(w.cap_usd) : '∞')
  );

  const p = w.cap_usd ? pct(w.spent_usd, w.cap_usd) : 0;

  const pctEl = $id(prefix + '-pct');
  if (pctEl) pctEl.textContent = w.cap_usd ? Math.round(p) + '%' : 'без лимита';

  // Прогресс-бар — как в окнах xKiro (warn/danger по порогам)
  const bar = $id(prefix + '-bar');
  const progress = $id(prefix + '-progress');
  if (bar) {
    bar.style.width = p + '%';
    bar.classList.remove('warn', 'danger');
    const cls = barClass(p);
    if (cls) bar.classList.add(cls);
  }
  if (progress) {
    progress.setAttribute('aria-valuenow', String(Math.round(p)));
    progress.setAttribute(
      'aria-valuetext',
      w.cap_usd
        ? `${fmtUsd(w.spent_usd)} из ${fmtUsd(w.cap_usd)}`
        : `${fmtUsd(w.spent_usd)} без лимита`
    );
  }

  const reset = $id(prefix + '-reset');
  if (reset) {
    reset.textContent = (w.resets_in_sec || 0) > 0 ? dur(w.resets_in_sec) : 'обновляется…';
  }
}

/* ---------- Token Harbor: недельная квота (free-tier) ---------- */

function renderTokenHarborCard(data) {
  const $card = $id('th-card');
  if (!$card) return;
  $card.hidden = false;
  const $err = $id('th-error');
  if ($err) $err.hidden = true;

  const plan = $id('th-plan');
  const planLabel = data.plan ? String(data.plan).trim() : '';
  if (plan) {
    plan.textContent = planLabel.toUpperCase();
    plan.hidden = !planLabel;
  }

  // Адаптер кладёт недельное окно в windows[]; берём первое kind === 'week'
  const w = Array.isArray(data.windows) ? data.windows.find(x => x && x.kind === 'week') : null;

  const planPct = w && Number.isFinite(w.plan_used_pct) ? w.plan_used_pct : 0;
  const freePct = w && Number.isFinite(w.used_pct) ? w.used_pct : 0;

  const setPercent = (valueId, barId, progressId, pct, label) => {
    const value = $id(valueId);
    if (value) value.textContent = Math.round(pct) + '%';
    const shown = Math.min(100, Math.max(0, pct));
    const bar = $id(barId);
    if (bar) {
      bar.style.width = shown + '%';
      bar.classList.remove('warn', 'danger');
      const cls = barClass(shown);
      if (cls) bar.classList.add(cls);
    }
    const progress = $id(progressId);
    if (progress) {
      progress.setAttribute('aria-valuenow', String(Math.round(shown)));
      progress.setAttribute('aria-valuetext', `${label}: ${Math.round(pct)}%`);
    }
  };

  setPercent('th-plan-usage', 'th-plan-bar', 'th-plan-progress', planPct, 'Agent Pass');
  setPercent('th-free-usage', 'th-free-bar', 'th-free-progress', freePct, 'Free model');

  // Момент сброса окна: либо resets_in_sec, либо timestamp (ISO/сек/мс).
  // Сохраняем дедлайн, чтобы таймер на странице обновлял «Сброс: …».
  tokenHarborResetDeadline = tokenHarborDeadline(w);
  tokenHarborFreeResetDeadline = tokenHarborResetDeadline;
  renderTokenHarborReset();
}

/** Дедлайн сброса недельного окна в мс или null, если API его не отдал. */
function tokenHarborDeadline(w) {
  if (!w) return null;
  if (Number.isFinite(w.resets_in_sec) && w.resets_in_sec > 0) {
    return Date.now() + w.resets_in_sec * 1000;
  }
  if (w.reset_at) {
    const raw = w.reset_at;
    // Число — секунды Unix, если меньше ~ 1e11 (иначе уже миллисекунды)
    const at = typeof raw === 'number' ? (raw < 1e11 ? raw * 1000 : raw) : new Date(raw).getTime();
    if (Number.isFinite(at)) return at;
  }
  return null;
}

function renderTokenHarborReset() {
  const render = (id, deadline) => {
    const reset = $id(id);
    if (!reset) return;
    if (deadline == null) {
      reset.textContent = '—';
      return;
    }
    const sec = Math.round((deadline - Date.now()) / 1000);
    reset.textContent = sec > 0 ? dur(sec) : 'обновляется…';
  };
  render('th-reset', tokenHarborResetDeadline);
  render('th-free-reset', tokenHarborFreeResetDeadline);
}

const loadTokenHarborCard = createWalletCard({
  id: 'tokenharbor',
  name: 'Token Harbor',
  cardId: 'th-card',
  errorId: 'th-error',
  errorPrefix: 'Не удалось получить квоту',
  hasKey: () => hasProviderKey('tokenharbor'),
  isActive: () => isActiveProvider('tokenharbor'),
  render: renderTokenHarborCard,
});

/* ---------- index: первые модели Combo ---------- */
async function loadIndexComboFirst() {
  const $sec = $id('index-combo');
  const $list = $id('index-combo-list');
  const $st = $id('index-combo-status');
  const $count = $id('index-combo-count');
  if (!$sec || !$list) return;
  if ($st) {
    $st.className = 'index-combo-status is-loading';
    $st.textContent = 'Загружаю маршруты…';
  }
  $sec.hidden = false;
  try {
    const combos = await loadComboList();
    if ($count) {
      $count.textContent = String(combos.length);
      $count.hidden = false;
    }
    if (!combos.length) {
      if ($st) {
        $st.className = 'index-combo-status is-empty';
        $st.textContent =
          'Маршрутов пока нет. Создайте первый маршрут, чтобы выбрать порядок моделей.';
      }
      $list.replaceChildren();
      return;
    }
    if ($st) {
      $st.textContent = '';
      $st.className = 'index-combo-status';
    }
    $list.replaceChildren();
    // Для каждого combo показываем первую модель, которая примет запрос.
    for (const c of combos) {
      const first = comboTargets(c)[0] || null;
      const row = document.createElement('article');
      row.className = 'index-combo-row';
      const name = document.createElement('h3');
      name.className = 'index-combo-name';
      name.textContent = c.name || c.id;
      const model = document.createElement('code');
      model.className = 'combo-model-id index-combo-model';
      model.textContent = first ? first.display : 'Модель не выбрана';
      if (!first) row.classList.add('is-unconfigured');
      row.append(name, model);
      $list.appendChild(row);
    }
  } catch {
    if ($st) {
      $st.className = 'index-combo-status is-error';
      $st.textContent =
        'Не удалось загрузить маршруты. Откройте настройки маршрутов и проверьте подключение.';
    }
  }
}

/* ---------- init & события ---------- */

/* ---------- индикация обновления на кнопке «Обновить» ---------- */

// Короткий ответ не должен «моргать»: иконка крутится минимум столько мс,
// иначе нажатие выглядит как будто ничего не произошло
const REFRESH_MIN_VISIBLE_MS = 700;
let refreshPending = 0;
let refreshVisibleUntil = 0;
let refreshHideTimer = 0;

/** Переключает «занятое» состояние кнопки: иконка крутится, кнопка ждёт. */
function setRefreshBusy(busy) {
  // Кнопка появляется вместе с topbar (partials.js) уже после eval модуля —
  // ищем в момент использования, а не на уровне модуля
  const btn = $id('btn-refresh');
  if (!btn) return;
  btn.classList.toggle('spinning', busy);
  btn.disabled = busy;
  if (busy) btn.setAttribute('aria-busy', 'true');
  else btn.removeAttribute('aria-busy');
}

/**
 * Держит анимацию кнопки, пока идёт хотя бы один запрос обновления:
 * раньше «spinning» снимался вместе с ответом активного провайдера, и
 * остальные карточки догружались без всякого индикатора.
 * @param {Array<Promise<unknown>|undefined>} pending — запросы обновления
 */
function withRefreshSpinner(pending) {
  refreshPending += 1;
  clearTimeout(refreshHideTimer);
  refreshHideTimer = 0;
  if (refreshPending === 1) {
    refreshVisibleUntil = Date.now() + REFRESH_MIN_VISIBLE_MS;
    setRefreshBusy(true);
  }
  return Promise.allSettled(pending).finally(() => {
    refreshPending -= 1;
    if (refreshPending > 0) return;
    const left = refreshVisibleUntil - Date.now();
    if (left <= 0) {
      setRefreshBusy(false);
      return;
    }
    refreshHideTimer = setTimeout(() => {
      refreshHideTimer = 0;
      setRefreshBusy(false);
    }, left);
  });
}

export async function init() {
  renderProviderLabel();
  initProviderCardSorting();
  renderAgentRouterRelease();
  // Экран «Нужен ключ» — только если ключей нет ни у одного провайдера
  const hasAnyKey =
    Boolean(keyForProvider(session.activeProvider.id)) ||
    session.activeProvider.hasKey ||
    session.providers.some(p => keyForProvider(p.id) || p.hasKey);
  if (!hasAnyKey) {
    $cards.hidden = true;
    $setup.hidden = false;
    setStatus('idle', 'Нужен ключ');
    loadAntigravityQuota();
    loadAgentRouterCard();
    loadOpenRouterCard();
    loadDeepSeekCard();
    loadTookenClubCard();
    loadSeloraCard();
    loadExperientialCard();
    loadTokenHarborCard();
    loadIndexComboFirst();
    return;
  }

  $setup.hidden = true;
  // Полосу статистики показываем сразу — даже если загрузка упала
  // (например, у активного провайдера нет ключа)
  $cards.hidden = false;
  // Страница не ждёт провайдеров: карточка помечается «загружается» и
  // догружается сама (P3-1) — иначе самый медленный ответ держал весь
  // экран в is-booting на 20–30 секунд.
  $cards.classList.add('is-loading');
  const usage = Promise.resolve()
    .then(loadUsage)
    .finally(() => $cards.classList.remove('is-loading'));
  // Кнопка «Обновить» крутится, пока не придут все блоки главной
  void withRefreshSpinner([
    usage,
    loadAntigravityQuota(),
    loadAgentRouterCard(),
    loadOpenRouterCard(),
    loadDeepSeekCard(),
    loadTookenClubCard(),
    loadSeloraCard(),
    loadExperientialCard(),
    loadTokenHarborCard(),
    loadIndexComboFirst(),
  ]);
}

// Обновление всех блоков главной
function refreshAll() {
  const pending = [
    loadUsage(),
    loadAntigravityQuota(),
    loadAgentRouterCard(),
    loadOpenRouterCard(),
    loadDeepSeekCard(),
    loadTookenClubCard(),
    loadSeloraCard(),
    loadExperientialCard(),
    loadTokenHarborCard(),
  ];
  renderAgentRouterRelease();
  return withRefreshSpinner(pending);
}

// Кнопка «Обновить» создаётся при инъекции topbar (на eval модуля
// её ещё нет), поэтому клик ловим делегированием
document.addEventListener('click', e => {
  if (e.target instanceof Element && e.target.closest('#btn-refresh')) refreshAll();
});

// Обновление при возврате на вкладку — не чаще раза в минуту и не
// поверх уже идущей загрузки: иначе быстрые переключения вкладок
// давали до семи запросов к провайдерам подряд (P3-3)
const FOCUS_REFRESH_MIN_MS = 60000;
let lastFocusRefresh = 0;
let refreshInFlight = false;

function refreshOnFocus() {
  if (refreshInFlight) return;
  const now = Date.now();
  if (now - lastFocusRefresh < FOCUS_REFRESH_MIN_MS) return;
  lastFocusRefresh = now;
  refreshInFlight = true;
  // refreshAll не возвращает промис — ждём паузу кадра, чтобы новые
  // вызовы не наложились на текущий веер запросов
  setTimeout(() => {
    refreshInFlight = false;
  }, 0);
  refreshAll();
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshOnFocus();
});

// Тикер обратных отсчётов: окна расхода, квоты Antigravity и таймер
// пула AgentRouter показывают время до сброса — раз в минуту (P3-3)
setInterval(() => {
  tickWindow('short');
  tickWindow('long');
  tickFree();
  tickAntigravity();
  renderAgentRouterRelease();
  renderTokenHarborReset();
}, 60000);

// После привязки Google в диалоге настроек — перезагрузить квоты
// (возвращаем результат: диалог показывает его в статусной строке)
onEvent('antigravity:authorized', () => loadAntigravityQuota());

// Настройки изменились (включая расписание и флаг уведомлений) — перепланируем
onEvent('settings:changed', () => renderAgentRouterRelease());

start();
