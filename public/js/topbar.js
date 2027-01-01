/* ============================================================
   AI Panel — верхняя панель: индикатор статуса, время обновления,
   сворачивание меню на мобильных.
   ============================================================ */

import { $id } from './dom.js';

let $statusDot, $statusText, $updated, $collapse, $toggle, $refreshSlot;

/** Кнопка «Выйти» видна только когда сервер требует вход (AIPANEL_AUTH_TOKEN). */
async function initAuthControls() {
  const $logout = $id('btn-logout');
  if (!$logout) return;
  try {
    const r = await fetch('/api/auth/status');
    const s = await r.json();
    if (!s || !s.authEnabled) return;
    $logout.hidden = false;
    $logout.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch {
        /* сессию всё равно сбрасываем локально */
      }
      location.replace('/login.html');
    });
  } catch {
    /* нет доступа к статусу — кнопку не показываем */
  }
}

function isMobile() {
  return window.innerWidth <= 600;
}

/**
 * Кнопка «Обновить» на главной: на мобильных она стоит в шапке рядом с темой
 * и бургером (в меню её нет), на десктопе — в полосе действий перед
 * «Настройками». Узел один: переносим его, чтобы не дублировать состояние
 * disabled/spinning и обработчик клика.
 */
function placeRefreshButton() {
  const btn = $id('btn-refresh');
  if (!btn) return;
  if (isMobile()) {
    if ($refreshSlot && btn.parentElement !== $refreshSlot) $refreshSlot.appendChild(btn);
    return;
  }
  const actions = document.querySelector('.topbar-actions');
  if (!actions || btn.parentElement === actions) return;
  actions.insertBefore(btn, $id('btn-settings'));
}

export function closeTopbar() {
  if ($collapse && $toggle) {
    $collapse.removeAttribute('data-open');
    if (isMobile()) {
      $collapse.setAttribute('aria-hidden', 'true');
    } else {
      $collapse.removeAttribute('aria-hidden');
    }
    $toggle.setAttribute('aria-expanded', 'false');
  }
}

export function initTopbar() {
  $statusDot = $id('status-dot');
  $statusText = $id('status-text');
  $updated = $id('updated');
  $collapse = $id('topbar-collapse');
  $toggle = $id('btn-topbar-toggle');
  $refreshSlot = $id('topbar-refresh-slot');
  placeRefreshButton();
  if (!$collapse || !$toggle) return;

  initAuthControls();

  $toggle.addEventListener('click', () => {
    const expanded = $toggle.getAttribute('aria-expanded') === 'true';
    if (expanded) {
      closeTopbar();
    } else {
      $collapse.setAttribute('data-open', '');
      $collapse.removeAttribute('aria-hidden');
      $toggle.setAttribute('aria-expanded', 'true');
    }
  });

  // Клик мимо открытого меню закрывает его
  document.addEventListener('click', e => {
    if ($toggle.getAttribute('aria-expanded') !== 'true') return;
    const bar = $toggle.closest('.topbar');
    if (bar && !bar.contains(e.target)) closeTopbar();
  });

  $collapse.querySelectorAll('.topnav a').forEach(a => {
    a.addEventListener('click', closeTopbar);
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 600) closeTopbar();
    placeRefreshButton();
  });
}

export function setStatus(type, text) {
  if (!$statusDot || !$statusText) return;
  $statusDot.className = 'dot ' + type;
  $statusText.textContent = text;
}

// Отметка времени в шапке — на любой странице после успешной загрузки
export function touchUpdated() {
  if ($updated) {
    $updated.textContent = new Date().toLocaleTimeString('ru', {
      hour12: false,
    });
    $updated.dateTime = new Date().toISOString();
    $updated.hidden = false;
  }
}
