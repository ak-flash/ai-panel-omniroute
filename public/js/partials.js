/* ============================================================
   AI Panel — shared HTML partials (single source of truth)
   ES-модуль: импортирует icon() из icons.js и экспортирует
   injectPartials() для boot.js.
   ============================================================ */

import { icon } from './icons.js';
import { setIcon } from './dom.js';

const _NAV = [
  { href: 'index.html', label: 'Статистика', page: 'index', icon: 'bar-chart' },
  { href: 'combo.html', label: 'Маршруты', page: 'combo', icon: 'arrows-right-left' },
  { href: 'models.html', label: 'Модели', page: 'models', icon: 'brain' },
  {
    href: 'cheatsheet.html',
    label: 'Шпаргалка',
    page: 'cheatsheet',
    icon: 'clipboard-document-list',
  },
];

const _STATUS_DEFAULTS = {
  index: 'Нужен ключ',
  combo: 'Загружаю…',
  models: 'Загружаю…',
  cheatsheet: 'Готово',
};

export function topbarHTML(page) {
  const statusText = _STATUS_DEFAULTS[page] || '';
  const nav = _NAV
    .map(n => {
      const cur = n.page === page ? ' aria-current="page"' : '';
      return `<a href="${n.href}"${cur}><span class="icon" aria-hidden="true">${icon(n.icon)}</span> ${n.label}</a>`;
    })
    .join('\n    ');

  const refreshBtn =
    page === 'index'
      ? '\n    <button id="btn-refresh" class="btn" disabled title="Обновить сейчас"><span class="icon">' +
        icon('arrow-path') +
        '</span> Обновить</button>'
      : '';

  return `<header class="topbar">
  <a class="brand" href="index.html"><span class="logo" aria-hidden="true">${icon('sparkles')}</span> AI Панель</a>
  <div class="topbar-collapse" id="topbar-collapse">
    <nav class="topnav" aria-label="Разделы панели">
      ${nav}
    </nav>
    <div class="topbar-actions"><span id="status-dot" class="dot"></span><span id="status-text" class="status-label">${statusText}</span><span id="updated-wrap" class="updated"><time id="updated" hidden></time></span>${refreshBtn}
      <button id="btn-settings" class="btn btn-primary" aria-haspopup="dialog">${icon('cog')} Настройки</button>
    </div>
  </div>
  <div class="topbar-end">
    <button id="btn-theme" class="btn" aria-label="Переключить тему" title="Переключить тему">${icon('moon')}</button>
    <button id="btn-logout" class="btn" hidden aria-label="Выйти" title="Выйти">Выйти</button>
    <button id="btn-topbar-toggle" class="topbar-toggle" aria-expanded="false" aria-controls="topbar-collapse" aria-label="Меню">${icon('bars-3')}</button>
  </div>
</header>`;
}

const _BANNER_HTML = `<div id="banner" class="banner" role="alert" hidden>
    <span id="banner-text"></span>
    <button id="banner-close" class="banner-close" aria-label="Закрыть">${icon('x-mark')}</button>
  </div>`;

export function bannerHTML() {
  return _BANNER_HTML;
}

const _DIALOG_HTML = `<dialog id="dlg" aria-labelledby="dlg-title">
  <form method="dialog" class="dlg-form">
    <div class="dlg-header">
      <h2 id="dlg-title">Настройки</h2>
      <button type="submit" class="dlg-close" aria-label="Закрыть настройки" title="Закрыть">${icon('x-mark')}</button>
    </div>
    <div class="dlg-tabs" role="tablist" aria-label="Разделы настроек">
      <button type="button" class="dlg-tab" id="dlg-tab-provider" role="tab" aria-selected="true" aria-controls="dlg-panel-provider">Провайдер</button>
      <button type="button" class="dlg-tab" id="dlg-tab-omni" role="tab" aria-selected="false" aria-controls="dlg-panel-omni" tabindex="-1">OmniRoute</button>
      <button type="button" class="dlg-tab" id="dlg-tab-notifications" role="tab" aria-selected="false" aria-controls="dlg-panel-notifications" tabindex="-1">Уведомления</button>
    </div>
    <div class="dlg-panel" id="dlg-panel-provider" role="tabpanel" aria-labelledby="dlg-tab-provider" tabindex="0">
    <div class="dlg-card">
      <div class="dlg-card-head dlg-omni-head">
        <span class="dlg-card-icon" aria-hidden="true">${icon('plug')}</span>
        <div>
          <h3 class="dlg-card-title">Провайдер</h3>
          <p class="dlg-card-sub">Хранятся на сервере в зашифрованном виде (SQLite + AES-256-GCM)</p>
        </div>
        <button type="button" id="dlg-provider-add" class="btn btn-primary dlg-card-action">+ Добавить</button>
      </div>
      <div class="table-wrap dlg-provider-table-wrap">
        <table class="dlg-provider-table">
          <tbody id="dlg-providers-list"><tr><td colspan="2" class="hint">Загрузка…</td></tr></tbody>
        </table>
      </div>
      <div id="dlg-provider-form" hidden>
        <div id="dlg-provider-add-fields" hidden>
          <label for="dlg-provider">Провайдер</label>
          <select id="dlg-provider" class="select">
            <option value="xkiro">xKiro</option>
            <option value="agentrouter">AgentRouter</option>
            <option value="openrouter">OpenRouter</option>
            <option value="deepseek">DeepSeek</option>
            <option value="selora">Selora</option>
            <option value="experiential">Experiential Labs</option>
            <option value="tokenharbor">Token Harbor</option>
            <option value="tookenclub">Tooken Club</option>
            <option value="antigravity">Antigravity</option>
          </select>
        </div>
        <div id="dlg-xkiro-fields">
          <label for="dlg-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-key" placeholder="sk-xt-…" autocomplete="off">
            <button type="button" id="dlg-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
        </div>
        <div id="dlg-agentrouter-fields" hidden>
          <div class="dlg-ar-row">
            <div class="dlg-ar-token">
              <label for="dlg-agentrouter-key">Access-токен</label>
              <div class="input-group">
                <input type="password" id="dlg-agentrouter-key" placeholder="Токен из Security Settings" autocomplete="off">
                <button type="button" id="dlg-agentrouter-toggle" class="btn btn-ghost" aria-label="Показать/скрыть токен">${icon('eye')}</button>
              </div>
            </div>
            <div class="dlg-ar-user">
              <label for="dlg-agentrouter-user">User ID</label>
              <input type="text" id="dlg-agentrouter-user" inputmode="numeric" placeholder="49521" autocomplete="off">
            </div>
          </div>
          <p class="hint">
            agentrouter.org → аватар → Security Settings → System Access Token →
            Generate; числовой ID — из профиля (New-Api-User).
            API-ключ (sk-…) не подходит: сайт принимает только access-токен.
          </p>
          <div class="dlg-ar-schedule">
            <label for="dlg-agentrouter-releases">Окна сброса (UTC, через запятую)</label>
            <input type="text" id="dlg-agentrouter-releases" placeholder="2, 11" autocomplete="off" inputmode="numeric" spellcheck="false" aria-describedby="dlg-agentrouter-releases-hint">
            <p class="hint" id="dlg-agentrouter-releases-hint">
              Формат: часы 0–23 через запятую, напр. «2,11».
            </p>
          </div>
        </div>
        <div id="dlg-openrouter-fields" hidden>
          <label for="dlg-openrouter-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-openrouter-key" placeholder="sk-or-…" autocomplete="off">
            <button type="button" id="dlg-openrouter-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
          <p class="hint">
            openrouter.ai → Keys → Create key. Один ключ используется и для
            каталога моделей, и для «Обновить рейтинг» на странице Модели
            (Artificial Analysis Engineering Index; для моделей вне него — Intelligence Index).
          </p>
        </div>
        <div id="dlg-deepseek-fields" hidden>
          <label for="dlg-deepseek-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-deepseek-key" placeholder="sk-…" autocomplete="off">
            <button type="button" id="dlg-deepseek-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
          <p class="hint">
            platform.deepseek.com → API keys → Create API key. Ключ используется
            для баланса аккаунта и каталога моделей.
          </p>
        </div>
        <div id="dlg-tokenharbor-fields" hidden>
          <label for="dlg-tokenharbor-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-tokenharbor-key" placeholder="th-…" autocomplete="off">
            <button type="button" id="dlg-tokenharbor-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
          <p class="hint">tokenharbor.ai → API keys. Ключ используется для каталога моделей и квоты.</p>
        </div>
        <div id="dlg-tookenclub-fields" hidden>
          <label for="dlg-tookenclub-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-tookenclub-key" placeholder="sk-…" autocomplete="off">
            <button type="button" id="dlg-tookenclub-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
          <p class="hint">
            tooken.club → Кабинет → API-ключи. OpenAI-совместимый gateway:
            каталог моделей и запросы через https://tooken.club/v1.
          </p>
        </div>
        <div id="dlg-selora-fields" hidden>
          <label for="dlg-selora-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-selora-key" placeholder="sk-gw-…" autocomplete="off">
            <button type="button" id="dlg-selora-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
          <p class="hint">
            selora.lol → Console → API Keys → Create key. Один ключ обслуживает
            и каталог моделей, и статистику: план, баланс и окна расхода
            (4-часовая сессия / неделя).
          </p>
        </div>
        <div id="dlg-experiential-fields" hidden>
          <label for="dlg-experiential-key">API-ключ</label>
          <div class="input-group">
            <input type="password" id="dlg-experiential-key" placeholder="sk-…" autocomplete="off">
            <button type="button" id="dlg-experiential-toggle" class="btn btn-ghost" aria-label="Показать/скрыть ключ">${icon('eye')}</button>
          </div>
          <p class="hint">Ключ создаётся в Experiential Labs → API Keys. API совместим с OpenAI.</p>
        </div>
        <div id="dlg-ag-fields" hidden>
          <div class="dlg-ag-login-line">
            <button type="button" id="dlg-ag-login" class="btn btn-primary">Войти через Google</button>
            <p class="hint">
              В открывшейся вкладке войдите в аккаунт. Браузер перейдёт на адрес вида
              <code>http://127.0.0.1:…/callback?code=…</code>.
              Скопируйте адрес целиком из адресной строки и вставьте ниже.
            </p>
          </div>
          <label for="dlg-ag-paste">Ссылка после входа</label>
          <div class="input-group">
            <input type="text" id="dlg-ag-paste" placeholder="http://127.0.0.1:…/callback?code=…" autocomplete="off">
            <button type="button" id="dlg-ag-paste-btn" class="btn">Применить</button>
          </div>
          <p class="hint" id="dlg-ag-login-status" aria-live="polite"></p>
          <p class="hint" id="dlg-ag-exp" hidden></p>
        </div>
      </div>
    </div>
    </div>
    <div class="dlg-panel" id="dlg-panel-omni" role="tabpanel" aria-labelledby="dlg-tab-omni" tabindex="0" hidden>
    <div class="dlg-card">
      <div class="dlg-card-head dlg-omni-head">
        <span class="dlg-card-icon" aria-hidden="true">${icon('arrows-right-left')}</span>
        <div>
          <h3 class="dlg-card-title">OmniRoute (Combo)</h3>
          <p class="dlg-card-sub">Адрес и ключ Combo-панели</p>
        </div>
        <button type="button" id="dlg-open-aliases" class="btn btn-ghost dlg-card-action">Настроить имена</button>
      </div>
      <label for="dlg-omni-urls">URL (по одному на строку — панель выберет доступный)</label>
      <textarea id="dlg-omni-urls" rows="3" placeholder="http://192.168.1.30:20128&#10;https://omni.example.com" autocomplete="off" spellcheck="false"></textarea>
      <label for="dlg-omni-key">API Key</label>
      <input type="password" id="dlg-omni-key" placeholder="sk-…" autocomplete="off">
    </div>
    <div id="dlg-result-omni" class="dlg-result" role="status" hidden></div>
    <div class="dlg-panel-actions">
      <button type="button" id="dlg-save-omni" class="btn btn-primary">Проверить и сохранить</button>
    </div>
    </div>
    <div class="dlg-panel" id="dlg-panel-notifications" role="tabpanel" aria-labelledby="dlg-tab-notifications" tabindex="0" hidden>
    <div class="dlg-card">
      <div class="dlg-card-head">
        <span class="dlg-card-icon" aria-hidden="true">${icon('bell')}</span>
        <div>
          <h3 class="dlg-card-title">Уведомления</h3>
          <p class="dlg-card-sub">Тост при достижении порога; пусто — не проверять</p>
        </div>
      </div>
      <div class="dlg-th">
        <div class="dlg-th-group" role="group" aria-labelledby="dlg-th-xkiro-title">
          <span class="dlg-th-group-title" id="dlg-th-xkiro-title">xKiro</span>
          <div class="dlg-th-row">
            <label for="dlg-th-xkiro-short">Короткое окно ≥</label>
            <span class="dlg-th-field">
              <input type="number" id="dlg-th-xkiro-short" min="1" max="100" placeholder="80" inputmode="decimal" autocomplete="off">
              <span class="dlg-th-unit" aria-hidden="true">%</span>
            </span>
          </div>
          <div class="dlg-th-row">
            <label for="dlg-th-xkiro-long">Длинное окно ≥</label>
            <span class="dlg-th-field">
              <input type="number" id="dlg-th-xkiro-long" min="1" max="100" placeholder="80" inputmode="decimal" autocomplete="off">
              <span class="dlg-th-unit" aria-hidden="true">%</span>
            </span>
          </div>
        </div>
        <div class="dlg-th-group" role="group" aria-labelledby="dlg-th-ar-title">
          <span class="dlg-th-group-title" id="dlg-th-ar-title">AgentRouter</span>
          <div class="dlg-th-row">
            <label for="dlg-th-ar-balance">Баланс ниже</label>
            <span class="dlg-th-field">
              <input type="number" id="dlg-th-ar-balance" min="0" step="0.5" placeholder="10" inputmode="decimal" autocomplete="off">
              <span class="dlg-th-unit" aria-hidden="true">$</span>
            </span>
          </div>
          <div class="dlg-th-row dlg-th-row--check">
            <label for="dlg-th-ar-release">Сброс пула</label>
            <span class="dlg-th-field dlg-th-field--check">
              <input type="checkbox" id="dlg-th-ar-release">
              <span class="dlg-th-unit">уведомлять</span>
            </span>
          </div>
          <p class="hint hint-flush" id="dlg-th-ar-notify-hint" aria-live="polite"></p>
          <button type="button" id="dlg-th-ar-notify-enable" class="btn btn-ghost" hidden>Включить уведомления браузера</button>
        </div>
        <div class="dlg-th-group" role="group" aria-labelledby="dlg-th-ag-title">
          <span class="dlg-th-group-title" id="dlg-th-ag-title">Antigravity</span>
          <div class="dlg-th-row">
            <label for="dlg-th-ag-remaining">Остаток &lt;</label>
            <span class="dlg-th-field">
              <input type="number" id="dlg-th-ag-remaining" min="1" max="100" placeholder="20" inputmode="decimal" autocomplete="off">
              <span class="dlg-th-unit" aria-hidden="true">%</span>
            </span>
          </div>
        </div>
      </div>
    </div>
    <div id="dlg-result-notifications" class="dlg-result" role="status" hidden></div>
    <div class="dlg-panel-actions">
      <button type="button" id="dlg-save-notifications" class="btn btn-primary">Сохранить</button>
    </div>
    </div>

    <dialog id="dlg-aliases-editor" class="dlg-aliases-editor" aria-labelledby="dlg-aliases-title">
      <div class="dlg-header">
        <h3 id="dlg-aliases-title">Имена</h3>
        <button type="button" class="dlg-close" id="dlg-aliases-close" aria-label="Закрыть имена">${icon('x-mark')}</button>
      </div>
    <div class="dlg-card">
      <div class="dlg-card-head">
        <span class="dlg-card-icon" aria-hidden="true">${icon('tag')}</span>
        <div>
          <h3 class="dlg-card-title">Сопоставление имён</h3>
          <p class="dlg-card-sub">ID из OmniRoute → отображаемое имя</p>
        </div>
        <button type="button" id="dlg-alias-add" class="btn btn-ghost dlg-card-action">+ Добавить</button>
      </div>
      <p class="hint hint-top-flush">Напр. <code>openai-compatible-chat-…</code> → <code>xKiro</code></p>
      <div id="dlg-aliases-list"></div>
    </div>
    <div id="dlg-result-aliases" class="dlg-result" role="status" hidden></div>
    <div class="dlg-panel-actions">
      <button type="button" id="dlg-save-aliases" class="btn btn-primary">Сохранить</button>
    </div>
    </div>
    </dialog>
  </form>
</dialog>`;

export function dialogHTML() {
  return _DIALOG_HTML;
}

export function liveRegionHTML() {
  return '<div aria-live="polite" class="visually-hidden" id="live"></div>';
}

/**
 * Inject all shared partials into placeholder elements.
 * Call once on boot before page init.
 * @param {string} page — current page id (index|combo|models|cheatsheet)
 */
export function initTheme() {
  function apply(t) {
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    else document.documentElement.removeAttribute('data-theme');
    var btn = document.getElementById('btn-theme');
    if (btn) {
      var isDark = t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
      setIcon(btn, isDark ? 'sun' : 'moon');
      btn.title = isDark ? 'Светлая тема' : 'Тёмная тема';
      btn.setAttribute('aria-label', btn.title);
    }
  }
  try {
    var saved = localStorage.getItem('theme');
    if (saved === 'light' || saved === 'dark') apply(saved);
    else apply(null);
  } catch {
    apply(null);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('#btn-theme');
    if (!b) return;
    var cur = document.documentElement.getAttribute('data-theme');
    if (!cur) cur = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    var next = cur === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem('theme', next);
    } catch {}
    apply(next);
  });
  try {
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
      try {
        if (!localStorage.getItem('theme')) apply(null);
      } catch {}
    });
  } catch {}
}

export function injectPartials(page) {
  const topbar = document.getElementById('tpl-topbar');
  // Разметка шаблонов — константы этого модуля (иконки из icons.js),
  // пользовательские данные сюда не подставляются
  /* eslint-disable no-unsanitized/property -- статичные шаблоны partials.js */
  if (topbar) topbar.outerHTML = topbarHTML(page);

  const banner = document.getElementById('tpl-banner');
  if (banner) banner.outerHTML = bannerHTML();

  const dialog = document.getElementById('tpl-dialog');
  if (dialog) dialog.outerHTML = dialogHTML();

  const live = document.getElementById('tpl-live');
  if (live) live.outerHTML = liveRegionHTML();
  /* eslint-enable no-unsanitized/property */
  initTheme();
}
