/* ============================================================
   AI Panel — диалог настроек (общий для всех страниц).

   Настройки разбиты на табы; каждый раздел сохраняется своей
   кнопкой — отдельным батчем PUT /api/config (saveSettings):
   либо весь набор ключей раздела, либо ни один. Сервер мержит
   только переданные ключи, поэтому разделы независимы.
   Секреты write-only: пустое поле секрета означает «не изменять»,
   а после успешной отправки поля очищаются — секреты не остаются
   в DOM.
   ============================================================ */

import { $id, on, renderMessage, setIcon, MARK_OK, MARK_X, MARK_BR } from './dom.js';
import {
  vaultGet,
  vaultSet,
  reloadAppConfig,
  getAgentRouterUserId,
  getAgRefreshToken,
  getOmniUrls,
  normalizeOmniUrls,
  saveSettings,
} from './settings.js';
import {
  providerRequest,
  omniFetch,
  COMBO_LIST_PATH,
  fetchGoogleTokenStatus,
  startGoogleAuth,
  pasteGoogleAuth,
  listProviderAccounts,
  createProviderAccount,
  updateProviderAccount,
  AG_ERROR_MESSAGES,
} from './api.js';
import { dur } from './formatters.js';
import { runProviderKeyCheck, PROVIDER_KEY_CHECKS } from './provider-key-check.js';
import { renderAliasRows, collectAliasesFromUI } from './aliases.js';
import {
  readNotificationThresholds,
  fillNotificationFields,
  updateArNotifyPermissionHint,
  enableArBrowserNotify,
  collectNotificationFields,
} from './dialog-notifications.js';
import { closeTopbar } from './topbar.js';
import { session } from './session.js';
import { emit } from './events.js';
import { showToast } from './toast.js';

let $dlg,
  $dlgKey,
  $dlgProviderAddFields,
  providerAccountMode = false,
  providerEditorAccountName = null,
  $dlgProviderFields = null,
  $dlgArKey,
  $dlgOrKey,
  $dlgDeepSeekKey,
  $dlgSeloraKey,
  $dlgExperientialKey,
  $dlgTokenHarborKey,
  $dlgTookenclubKey,
  $dlgArUser,
  $dlgArReleases,
  $dlgToggle,
  $dlgArToggle,
  $dlgOrToggle,
  $dlgDeepSeekToggle,
  $dlgSeloraToggle,
  $dlgExperientialToggle,
  $dlgRemove;

// Табы диалога: каждый раздел — своя панель и своя кнопка сохранения
const DLG_TABS = [
  {
    tab: 'dlg-tab-provider',
    panel: 'dlg-panel-provider',
    result: null,
    save: null,
  },
  {
    tab: 'dlg-tab-omni',
    panel: 'dlg-panel-omni',
    result: 'dlg-result-omni',
    save: 'dlg-save-omni',
  },
  {
    tab: 'dlg-tab-notifications',
    panel: 'dlg-panel-notifications',
    result: 'dlg-result-notifications',
    save: 'dlg-save-notifications',
  },
];

// Переключение таба по паттерну ARIA tabs: aria-selected, hidden-панели,
// roving tabindex; выбор запоминается в хранилище как dlgTab
function selectDlgTab(tabId, { focus = false } = {}) {
  const idx = DLG_TABS.findIndex(t => t.tab === tabId);
  if (idx < 0) return;
  for (let i = 0; i < DLG_TABS.length; i++) {
    const $tab = $id(DLG_TABS[i].tab);
    const $panel = $id(DLG_TABS[i].panel);
    if ($tab) {
      $tab.setAttribute('aria-selected', String(i === idx));
      $tab.tabIndex = i === idx ? 0 : -1;
    }
    if ($panel) $panel.hidden = i !== idx;
  }
  if (focus) {
    const $tab = $id(DLG_TABS[idx].tab);
    if ($tab) $tab.focus();
  }
  if (vaultGet('dlgTab') !== tabId) vaultSet('dlgTab', tabId);
}

// Стрелки/Home/End по таб-бару: выбор раздела + перенос фокуса
function onDlgTabsKeydown(e) {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (step === undefined && e.key !== 'Home' && e.key !== 'End') return;
  const idx = DLG_TABS.findIndex(
    t => document.activeElement && t.tab === document.activeElement.id
  );
  if (idx < 0) return;
  e.preventDefault();
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? DLG_TABS.length - 1
        : (idx + step + DLG_TABS.length) % DLG_TABS.length;
  selectDlgTab(DLG_TABS[next].tab, { focus: true });
}

// Статусная строка раздела (роль status, цвет ok/err).
// message — текст с маркерами [[ok]]/[[x]]/[[br]]; данные провайдера
// выводятся текстовыми узлами (см. renderMessage).
function showResult($el, isErr, message) {
  if (!$el) return;
  $el.hidden = false;
  $el.className = 'dlg-result ' + (isErr ? 'err' : 'ok');
  renderMessage($el, message);
}

// Показ/скрытие полей выбранного в настройках провайдера
function renderDlgProviderFields() {
  const $sel = $id('dlg-provider');
  if (!$sel) return;
  const v = $sel.value;
  const $xkiro = $id('dlg-xkiro-fields');
  const $ar = $id('dlg-agentrouter-fields');
  const $or = $id('dlg-openrouter-fields');
  const $deepseek = $id('dlg-deepseek-fields');
  const $selora = $id('dlg-selora-fields');
  const $experiential = $id('dlg-experiential-fields');
  const $tokenharbor = $id('dlg-tokenharbor-fields');
  const $tookenclub = $id('dlg-tookenclub-fields');
  const $ag = $id('dlg-ag-fields');
  if ($xkiro) $xkiro.hidden = v !== 'xkiro';
  if ($ar) $ar.hidden = v !== 'agentrouter';
  if ($or) $or.hidden = v !== 'openrouter';
  if ($deepseek) $deepseek.hidden = v !== 'deepseek';
  if ($selora) $selora.hidden = v !== 'selora';
  if ($experiential) $experiential.hidden = v !== 'experiential';
  if ($tokenharbor) $tokenharbor.hidden = v !== 'tokenharbor';
  if ($tookenclub) $tookenclub.hidden = v !== 'tookenclub';
  if ($ag) $ag.hidden = v !== 'antigravity';
  // У Antigravity в диалоге нет ключа: токен задаётся входом через Google,
  // поэтому «Проверить и сохранить» и «Удалить ключ» здесь не показываем
  const noKeyFields = v === 'antigravity';
  const $save = $id('dlg-provider-editor-save');
  const $remove = $id('dlg-remove');
  // Форма подключения живёт только в отдельном окне: в панели настроек
  // остаётся таблица сохранённых провайдеров.
  if ($dlgProviderFields) $dlgProviderFields.hidden = !providerAccountMode;
  if ($save) $save.hidden = noKeyFields;
  if ($remove) $remove.hidden = true;
}

// Обновляет статусную строку в форме Antigravity по данным сервера
// (сами токены клиенту не возвращаются — только флаги и время истечения)
async function refreshAgStatus(prefix) {
  const $exp = $id('dlg-ag-exp');
  if (!$exp) return;
  try {
    const s = await fetchGoogleTokenStatus();
    const parts = [];
    if (s.hasToken) parts.push(MARK_OK + ' Токен задан на сервере');
    else if (getAgRefreshToken()) parts.push('Связка в браузере — сервер обновит токен сам');
    else parts.push('Токен не задан');
    if (s.hasToken && s.tokenExpiresAt) {
      const remainSec = Math.floor((s.tokenExpiresAt - Date.now()) / 1000);
      parts.push(
        remainSec > 0
          ? 'истекает через ' + dur(remainSec)
          : s.hasRefresh
            ? 'истёк — обновится автоматически'
            : 'истёк — войдите заново'
      );
    }
    if (s.hasRefresh) parts.push('автообновление включено');
    renderMessage($exp, (prefix ? prefix + ' ' : '') + parts.join(', ') + '.');
    $exp.hidden = false;
  } catch {
    /* нет API — статусную строку не трогаем */
  }
}

const ACCOUNT_PROVIDER_LABELS = {
  xkiro: 'xKiro',
  agentrouter: 'AgentRouter',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  selora: 'Selora',
  experiential: 'Experiential Labs',
  tokenharbor: 'Token Harbor',
  tookenclub: 'Tooken Club',
  antigravity: 'Antigravity',
};

function selectedCredentialFields(provider) {
  if (provider === 'agentrouter') {
    return { api_key: $dlgArKey?.value.trim() || '', user_id: $dlgArUser?.value.trim() || '' };
  }
  if (provider === 'antigravity') return {};
  if (provider === 'omniroute')
    return {
      url: $id('dlg-omni-urls')?.value.trim() || '',
      key: $id('dlg-omni-key')?.value.trim() || '',
    };
  const key = {
    xkiro: $dlgKey,
    openrouter: $dlgOrKey,
    deepseek: $dlgDeepSeekKey,
    selora: $dlgSeloraKey,
    experiential: $dlgExperientialKey,
    tokenharbor: $dlgTokenHarborKey,
    tookenclub: $dlgTookenclubKey,
  }[provider];
  return { api_key: key?.value.trim() || '' };
}

function renderProviderAccounts(accounts = []) {
  const list = $id('dlg-providers-list');
  if (!list) return;
  list.textContent = '';
  if (!accounts.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 2;
    cell.className = 'hint';
    cell.textContent = 'Пока нет настроенных провайдеров';
    row.appendChild(cell);
    list.appendChild(row);
    return;
  }
  for (const account of accounts) {
    const providers = Array.isArray(account.providers)
      ? account.providers.filter(id => ACCOUNT_PROVIDER_LABELS[id])
      : Object.keys(ACCOUNT_PROVIDER_LABELS).filter(
          id => account['has' + id.charAt(0).toUpperCase() + id.slice(1)]
        );
    for (const provider of providers) {
      const row = document.createElement('tr');
      const providerCell = document.createElement('td');
      providerCell.textContent = ACCOUNT_PROVIDER_LABELS[provider];
      const actionCell = document.createElement('td');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost btn-sm';
      edit.textContent = 'Редактировать';
      edit.dataset.account = account.name;
      edit.dataset.provider = provider;
      edit.addEventListener('click', () => openProviderEditor(account.name, provider));
      actionCell.appendChild(edit);
      row.append(providerCell, actionCell);
      list.appendChild(row);
    }
  }
}

function ensureProviderEditorDialog() {
  let editor = $id('dlg-provider-editor');
  if (editor) return editor;
  editor = document.createElement('dialog');
  editor.id = 'dlg-provider-editor';
  editor.className = 'dlg-provider-editor';
  editor.setAttribute('aria-labelledby', 'dlg-provider-editor-title');
  const header = document.createElement('div');
  header.className = 'dlg-header';
  const title = document.createElement('h3');
  title.id = 'dlg-provider-editor-title';
  title.textContent = 'Добавить провайдера';
  title.className = 'dlg-provider-editor-title';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dlg-close';
  close.textContent = '×';
  close.addEventListener('click', () => editor.close());
  header.append(title, close);
  editor.appendChild(header);
  const form = $id('dlg-provider-form');
  if (form) {
    editor.appendChild(form);
    form.hidden = false;
  }
  // Статус и кнопки — свои: элементы панели настроек остаются на месте
  const result = document.createElement('div');
  result.id = 'dlg-provider-editor-result';
  result.className = 'dlg-result';
  result.setAttribute('role', 'status');
  result.hidden = true;
  const actions = document.createElement('div');
  actions.className = 'dlg-panel-actions';
  const save = document.createElement('button');
  save.type = 'button';
  save.id = 'dlg-provider-editor-save';
  save.className = 'btn btn-primary';
  save.textContent = 'Проверить и сохранить';
  save.addEventListener('click', () => {
    saveProviderSettings();
  });
  actions.appendChild(save);
  editor.append(result, actions);
  document.body.appendChild(editor);
  return editor;
}

// Сброс полей редактора: секреты не должны переноситься между открытиями
function resetProviderEditorFields() {
  for (const input of [
    $dlgKey,
    $dlgArKey,
    $dlgOrKey,
    $dlgDeepSeekKey,
    $dlgSeloraKey,
    $dlgExperientialKey,
    $dlgTokenHarborKey,
    $dlgTookenclubKey,
    $id('dlg-ag-paste'),
  ]) {
    if (input) input.value = '';
  }
  const result = $id('dlg-provider-editor-result');
  if (result) {
    result.hidden = true;
    result.textContent = '';
    result.className = 'dlg-result';
  }
}

// Открывает редактор подключения. accountName == null — добавление,
// иначе редактирование подписи аккаунта (имя в интерфейсе не показываем).
function openProviderEditor(accountName, providerId) {
  providerAccountMode = true;
  const editor = ensureProviderEditorDialog();
  resetProviderEditorFields();
  providerEditorAccountName = accountName || null;
  editor?.classList.toggle('is-editing', Boolean(accountName));
  const title = $id('dlg-provider-editor-title');
  if (title) title.textContent = accountName ? 'Редактировать провайдера' : 'Добавить провайдера';
  const select = $id('dlg-provider');
  if (select) select.value = providerId || 'xkiro';
  if ($dlgProviderAddFields) $dlgProviderAddFields.hidden = false;
  renderDlgProviderFields();
  if (editor && !editor.open) editor.showModal();
  const focusTarget = $id('dlg-provider');
  if (focusTarget) focusTarget.focus();
}

async function loadProviderAccounts() {
  try {
    const result = await listProviderAccounts();
    renderProviderAccounts(result.accounts || []);
  } catch (err) {
    const list = $id('dlg-providers-list');
    if (list) list.textContent = 'Не удалось загрузить список: ' + (err.message || err);
  }
}

function openDialog() {
  providerAccountMode = false;
  if ($dlgProviderAddFields) $dlgProviderAddFields.hidden = true;
  $dlgKey.value = '';
  if ($dlgArKey) $dlgArKey.value = '';
  if ($dlgOrKey) $dlgOrKey.value = '';
  if ($dlgDeepSeekKey) $dlgDeepSeekKey.value = '';
  if ($dlgSeloraKey) $dlgSeloraKey.value = '';
  if ($dlgExperientialKey) $dlgExperientialKey.value = '';
  if ($dlgTokenHarborKey) $dlgTokenHarborKey.value = '';
  if ($dlgTookenclubKey) $dlgTookenclubKey.value = '';
  if ($dlgArUser) $dlgArUser.value = getAgentRouterUserId();
  if ($dlgArReleases) {
    // Легаси-значение 'hide' (от промежуточной версии) показываем как пустое
    const raw = vaultGet('agentrouterReleaseHoursUtc') || '';
    $dlgArReleases.value = raw === 'hide' ? '' : raw;
  }
  renderAliasRows();
  fillNotificationFields(readNotificationThresholds());
  const $omniUrls = $id('dlg-omni-urls');
  const $omniKey = $id('dlg-omni-key');
  if ($omniUrls) $omniUrls.value = getOmniUrls().join('\n');
  if ($omniKey) $omniKey.value = '';
  // Статус токена — с сервера (сами секреты клиенту не возвращаются)
  refreshAgStatus();
  loadProviderAccounts();
  // Статусные строки всех разделов — чистые
  for (const t of DLG_TABS) {
    const $res = $id(t.result);
    if ($res) {
      $res.hidden = true;
      $res.textContent = '';
    }
  }
  // Восстанавливаем последнего выбранного в диалоге провайдера
  const $dlgProvider = $id('dlg-provider');
  if ($dlgProvider) {
    let savedDlgProvider = 'xkiro';
    try {
      savedDlgProvider = vaultGet('dlgProvider') || '' || 'xkiro';
    } catch {
      /* нет хранилища */
    }
    // Список провайдеров — с сервера (/api/config): хардкод здесь
    // расходился с реестром, и новый провайдер не восстанавливался
    // при открытии диалога.
    const known = (session.providers.length ? session.providers : []).map(p => p.id);
    $dlgProvider.value =
      known.includes(savedDlgProvider) ||
      // фолбэк, пока /api/config ещё не загружен (режим file://)
      $dlgProvider.querySelector(`option[value="${savedDlgProvider}"]`)
        ? savedDlgProvider
        : 'xkiro';
    renderDlgProviderFields();
  }
  // Восстанавливаем последний открытый раздел
  selectDlgTab(vaultGet('dlgTab') || DLG_TABS[0].tab);
  $dlg.showModal();
  closeTopbar();
}

// Добавление пустой строки сопоставления
function addAliasRow() {
  const list = $id('dlg-aliases-list');
  if (!list) return;
  const empty = list.querySelector('.hint');
  if (empty) empty.remove();
  const row = document.createElement('div');
  row.className = 'alias-row';
  const inId = document.createElement('input');
  inId.type = 'text';
  inId.placeholder = 'ID из OmniRoute';
  inId.dataset.aliasId = '__new_' + Date.now();
  const inName = document.createElement('input');
  inName.type = 'text';
  inName.placeholder = 'Имя';
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'btn btn-ghost';
  setIcon(del, 'x-mark');
  del.setAttribute('aria-label', 'Удалить');
  del.addEventListener('click', () => row.remove());
  row.append(inId, inName, del);
  list.appendChild(row);
  inId.focus();
}

// Вход через Google: открываем вкладку авторизации, после входа пользователь
// копирует адрес из адресной строки (loopback-redirect) и вставляет его
// в поле «Ссылка после входа» — сервер обменяет код на токены.
//
// Важно: открываем именно НОВУЮ ВКЛАДКУ (target '_blank'), а не popup-окно.
// Браузеры принудительно закрывают popup после редиректа на loopback, а
// вкладки — никогда, поэтому адрес остаётся доступен для копирования.
async function agLogin() {
  const $st = $id('dlg-ag-login-status');
  const setStatusLocal = t => {
    if ($st) $st.textContent = t;
  };
  // Вкладку открываем синхронно по клику (до await), иначе сработает
  // блокировщик всплывающих окон; адрес подставляем после ответа сервера.
  const tab = window.open('', '_blank');
  try {
    const url = await startGoogleAuth();
    if (tab) tab.location.href = url;
    else window.open(url, '_blank');
    setStatusLocal(
      'Открыта вкладка Google. После входа скопируйте адрес из адресной строки (http://127.0.0.1:…) и вставьте в поле ниже.'
    );
    const $paste = $id('dlg-ag-paste');
    if ($paste) $paste.focus();
  } catch (err) {
    setStatusLocal('Ошибка: ' + (err && err.message ? err.message : err));
  }
}

// Основной flow: вставить ссылку, на которую ушёл браузер после входа в Google
async function agPaste() {
  const $st = $id('dlg-ag-login-status');
  const $inp = $id('dlg-ag-paste');
  if (!$inp || !$inp.value.trim()) return;
  try {
    if ($st) $st.textContent = 'Обмениваю код авторизации…';
    await pasteGoogleAuth($inp.value.trim());
    $inp.value = '';
    // Refresh уже сохранён сервером в SQLite (зашифровано).
    // Страницы, у которых есть блок квот (главная), перезагружают их
    // по событию и возвращают результат — он идёт в статусную строку.
    const results = await emit('antigravity:authorized');
    const q = results.find(r => r != null) || null;
    if ($st) {
      renderMessage(
        $st,
        q && !q.error
          ? MARK_OK + ' Авторизация выполнена — квоты загружены'
          : 'Авторизация выполнена, но квоты не получены: ' +
              ((q && AG_ERROR_MESSAGES[q.error]) || (q && q.error) || 'неизвестная ошибка')
      );
    }
    refreshAgStatus();
  } catch (err) {
    if ($st) $st.textContent = 'Ошибка: ' + (err && err.message ? err.message : err);
  }
}

// ---------- Раздел «Провайдер»: ключ + проверка ----------

async function saveProviderSettings() {
  const $dlgProviderSel = $id('dlg-provider');
  const providerId = $dlgProviderSel ? $dlgProviderSel.value : 'xkiro';
  if (!providerAccountMode) return saveLegacyProviderSettings();
  // Имя аккаунта скрыто в UI: новые подключения объединяются в первый
  // существующий аккаунт, а при первом добавлении создаётся default.
  const requestedAccountName = providerEditorAccountName;
  const $accountResult = $id('dlg-provider-editor-result');
  const saveButton = $id('dlg-provider-editor-save');
  if (providerId === 'antigravity') {
    showResult(
      $accountResult,
      true,
      'Antigravity настраивается через вход Google и пока не добавляется в аккаунты'
    );
    return;
  }
  const credentials = selectedCredentialFields(providerId);
  const hasSecret = Object.values(credentials).some(Boolean);
  if (!hasSecret) {
    showResult($accountResult, true, 'Укажите API-ключ провайдера');
    return;
  }
  if (providerId === 'agentrouter' && !credentials.user_id) {
    showResult($accountResult, true, 'Укажите User ID AgentRouter');
    return;
  }
  // The account store uses the historical AgentRouter field names.
  const storedCredentials =
    providerId === 'agentrouter'
      ? { key: credentials.api_key, userId: credentials.user_id }
      : credentials;
  const previousLine = $accountResult;
  let checkPassed = true;
  if (PROVIDER_KEY_CHECKS[providerId] && credentials.api_key) {
    await runProviderKeyCheck({
      id: providerId,
      candidate: credentials.api_key,
      userId: credentials.user_id,
      request: (path, payload) =>
        providerRequest(path, {
          provider: { id: providerId, name: ACCOUNT_PROVIDER_LABELS[providerId] },
          key: payload.key,
          userId: payload.userId,
        }),
      readFlag: () => false,
      setLine: (line, isErr) => {
        checkPassed = !isErr;
        showResult(previousLine, isErr, line);
      },
    });
    if (!checkPassed) return;
  }
  if (saveButton) {
    saveButton.disabled = true;
    saveButton.dataset.busy = '1';
  }
  try {
    const accountResult = (await listProviderAccounts()).accounts || [];
    const accountName = requestedAccountName || accountResult[0]?.name || 'default';
    const existingAccount = accountResult.some(
      account => account.name.toLowerCase() === accountName.toLowerCase()
    );
    if (existingAccount) {
      await updateProviderAccount(accountName, { [providerId]: storedCredentials });
    } else {
      await createProviderAccount(accountName, { [providerId]: storedCredentials });
    }
    showToast('Сохранено');
    resetProviderEditorFields();
    try {
      renderProviderAccounts((await listProviderAccounts()).accounts || []);
    } catch {
      // Сохранение уже подтверждено сервером; таблица обновится при следующем открытии.
    }
    showResult(previousLine, false, 'Сохранено.');
    const editor = $id('dlg-provider-editor');
    if (editor && editor.open) editor.close();
  } catch (err) {
    showResult(previousLine, true, 'Сохранить не удалось: ' + (err.message || err));
    showToast('Не удалось сохранить провайдера', { type: 'error' });
  } finally {
    if (saveButton) {
      saveButton.disabled = false;
      delete saveButton.dataset.busy;
    }
  }
}

async function saveLegacyProviderSettings() {
  const $dlgProviderSel = $id('dlg-provider');
  // Проверяем ключ того провайдера, который выбран в разделе
  const dlgProvider = $dlgProviderSel ? $dlgProviderSel.value : 'xkiro';
  const arUserCandidate = $dlgArUser ? $dlgArUser.value.trim() : '';

  // Секреты write-only: пустое поле означает «не изменять».
  // User ID не секретен и сохраняется всегда. Окна сброса — тоже
  // не секрет, сохраняем как строку «2,11» (пусто → дефолт провайдера).
  const rawArReleases = $dlgArReleases ? $dlgArReleases.value.trim() : '';
  // Валидация на клиенте до отправки, чтобы не уходить в 400
  if (rawArReleases) {
    const parts = rawArReleases.split(',');
    let bad = null;
    for (const p of parts) {
      const t = p.trim();
      if (!t) continue;
      const h = Number(t);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        bad = t;
        break;
      }
    }
    if (bad !== null) {
      showResult(
        $id('dlg-result-provider'),
        true,
        'Некорректные часы: «' + bad + '» — допустимы целые 0..23 через запятую'
      );
      return;
    }
  }
  // Нормализуем «2, 11,2 » → «2,11» для сравнения с хранилищем.
  // Пусто → '' означает «скрыть» (клиент не показывает блок).
  let normalizedReleases = '';
  if (rawArReleases) {
    const seen = new Set();
    for (const p of rawArReleases.split(',')) {
      const t = p.trim();
      if (!t) continue;
      const h = Number(t);
      if (Number.isInteger(h) && h >= 0 && h <= 23) seen.add(h);
    }
    normalizedReleases = [...seen].sort((a, b) => a - b).join(',');
  }
  const storedReleases = String(vaultGet('agentrouterReleaseHoursUtc') || '').trim();
  const entries = { agentrouterUserId: arUserCandidate };
  // Отправляем окна только если изменились — сохраняет совместимость
  // с тестами, где поле остаётся пустым и не должно уходить в PUT
  if (normalizedReleases !== storedReleases) {
    const dlgProviderVal = $id('dlg-provider')?.value || '';
    const isArProviderActive = dlgProviderVal === 'agentrouter';
    if (isArProviderActive || rawArReleases) {
      entries.agentrouterReleaseHoursUtc = normalizedReleases;
    }
  }
  const xkiroCandidate = $dlgKey.value.trim();
  const arCandidate = $dlgArKey ? $dlgArKey.value.trim() : '';
  const orCandidate = $dlgOrKey ? $dlgOrKey.value.trim() : '';
  const deepseekCandidate = $dlgDeepSeekKey ? $dlgDeepSeekKey.value.trim() : '';
  const seloraCandidate = $dlgSeloraKey ? $dlgSeloraKey.value.trim() : '';
  const experientialCandidate = $dlgExperientialKey ? $dlgExperientialKey.value.trim() : '';
  const tokenharborCandidate = $dlgTokenHarborKey ? $dlgTokenHarborKey.value.trim() : '';
  const tookenclubCandidate = $dlgTookenclubKey ? $dlgTookenclubKey.value.trim() : '';
  if (xkiroCandidate) entries.xkiroKey = xkiroCandidate;
  if (arCandidate) entries.agentrouterKey = arCandidate;
  if (orCandidate) entries.openrouterKey = orCandidate;
  if (deepseekCandidate) entries.deepseekKey = deepseekCandidate;
  if (seloraCandidate) entries.seloraKey = seloraCandidate;
  if (tokenharborCandidate) entries.tokenharborKey = tokenharborCandidate;
  if (experientialCandidate) entries.experientialKey = experientialCandidate;
  if (tookenclubCandidate) entries.tookenclubKey = tookenclubCandidate;

  const $res = $id('dlg-result-provider');
  const saved = await saveSettings(entries);
  if (!saved.ok) {
    showResult($res, true, 'Сохранить не удалось: ' + (saved.message || 'ошибка записи'));
    return;
  }

  // Секреты не оставляем в полях формы после отправки
  $dlgKey.value = '';
  if ($dlgArKey) $dlgArKey.value = '';
  if ($dlgOrKey) $dlgOrKey.value = '';
  if ($dlgDeepSeekKey) $dlgDeepSeekKey.value = '';
  if ($dlgSeloraKey) $dlgSeloraKey.value = '';
  if ($dlgExperientialKey) $dlgExperientialKey.value = '';
  if ($dlgTokenHarborKey) $dlgTokenHarborKey.value = '';
  if ($dlgTookenclubKey) $dlgTookenclubKey.value = '';
  // Перечитываем /api/config: флаги has*Key у провайдеров обновились,
  // иначе страница до перезагрузки считала, что ключа нет (P3-7)
  await refreshProviderFlags();
  emit('settings:changed');

  showResult($res, false, 'Сохранено.');
  const setLine = (line, isErr) => showResult($res, isErr, 'Сохранено.' + MARK_BR + line);
  const candidate =
    dlgProvider === 'agentrouter'
      ? arCandidate
      : dlgProvider === 'openrouter'
        ? orCandidate
        : dlgProvider === 'deepseek'
          ? deepseekCandidate
          : dlgProvider === 'selora'
            ? seloraCandidate
            : dlgProvider === 'experiential'
              ? experientialCandidate
              : dlgProvider === 'tokenharbor'
                ? tokenharborCandidate
                : dlgProvider === 'tookenclub'
                  ? tookenclubCandidate
                  : xkiroCandidate;
  // antigravity: токен живёт на сервере — проверять в диалоге нечего
  await runProviderKeyCheck({
    id: dlgProvider,
    candidate,
    userId: arUserCandidate,
    request: (path, payload) => providerRequest(path, payload),
    readFlag: flag => vaultGet(flag),
    setLine,
  });
}

// ---------- Раздел «OmniRoute»: адрес + ключ + проверка ----------

async function saveOmniSettings() {
  const $omniUrls = $id('dlg-omni-urls');
  const $omniKey = $id('dlg-omni-key');
  const list = normalizeOmniUrls($omniUrls ? $omniUrls.value : '');
  if ($omniUrls) $omniUrls.value = list.join('\n');
  const omniKeyValue = $omniKey ? $omniKey.value.trim() : '';

  // Запоминаем, какие адреса были до сохранения (чтобы очистить legacy,
  // если пользователь удалил старый адрес из списка)
  const previousUrls = getOmniUrls();
  const removedUrls = previousUrls.filter(u => !list.includes(u));

  const entries = { omniUrls: list.join('\n') };
  // Если старый одиночный URL исчез из списка — очищаем его
  if (removedUrls.length > 0) {
    entries.omniUrl = '';
  }
  if (omniKeyValue) entries.omniKey = omniKeyValue;

  const $res = $id('dlg-result-omni');
  const saved = await saveSettings(entries);
  if (!saved.ok) {
    showResult($res, true, 'Сохранить не удалось: ' + (saved.message || 'ошибка записи'));
    return;
  }

  // Секрет не оставляем в поле формы после отправки
  if ($omniKey) $omniKey.value = '';
  emit('settings:changed');

  // Пустое поле ключа = «не изменять»: сообщаем, если ключ сохранён ранее
  const keyNote =
    !omniKeyValue && vaultGet('hasOmniKey')
      ? MARK_BR + 'Ключ сохранён ранее — пустое поле его не меняет'
      : '';
  const renderLine = (line, isErr) =>
    showResult($res, isErr, 'Сохранено.' + MARK_BR + line + keyNote);
  const summary = !list.length
    ? 'OmniRoute: не задан'
    : list.length === 1
      ? 'OmniRoute: ' + list[0] + ' — проверяю…'
      : 'OmniRoute: адресов ' + list.length + ' — проверяю…';
  renderLine(summary, false);

  // Фоновая проверка OmniRoute — уточняет строку результата
  if (list.length) {
    console.info('[OmniRoute] проверка', list);
    omniFetch(COMBO_LIST_PATH)
      .then(data => {
        const n = Array.isArray(data)
          ? data.length
          : Array.isArray(data.combos)
            ? data.combos.length
            : Array.isArray(data.data)
              ? data.data.length
              : 0;
        console.info('[OmniRoute] OK', data);
        renderLine(
          'OmniRoute ' + MARK_OK + ' — доступно combo: ' + n + ' (адресов: ' + list.length + ')',
          false
        );
      })
      .catch(err => {
        console.warn('[OmniRoute] проверка не прошла', err);
        const isErr = !(err && err.status === 400); // 400 без URL не считаем критичным
        renderLine(
          'OmniRoute ' + MARK_X + ' — ' + (err && err.message ? err.message : String(err)),
          isErr
        );
      });
  }
}

// ---------- Раздел «Уведомления»: пороги ----------

async function saveNotificationSettings() {
  const $res = $id('dlg-result-notifications');
  // Пороги: собираем числа из полей, сериализуем JSON
  const saved = await saveSettings({
    notificationThresholds: JSON.stringify(collectNotificationFields()),
  });
  if (!saved.ok) {
    showResult($res, true, 'Сохранить не удалось: ' + (saved.message || 'ошибка записи'));
    return;
  }
  emit('settings:changed');
  showResult($res, false, 'Сохранено.');
}

// ---------- Раздел «Сопоставление имён»: алиасы ----------

async function saveAliasSettings() {
  const $res = $id('dlg-result-aliases');
  const aliasMap = collectAliasesFromUI();
  const saved = await saveSettings({
    aliases: JSON.stringify(Object.entries(aliasMap).filter(([id, name]) => id && name)),
  });
  if (!saved.ok) {
    showResult($res, true, 'Сохранить не удалось: ' + (saved.message || 'ошибка записи'));
    return;
  }
  emit('settings:changed');
  showResult($res, false, 'Сохранено.');
}

/** Обновляет session.providers после сохранения ключей: флаги has*Key
 *  приходят с сервера, а кеш /api/config устарел. */
async function refreshProviderFlags() {
  const cfg = await reloadAppConfig();
  if (!cfg || !Array.isArray(cfg.providers) || !cfg.providers.length) return;
  session.providers = cfg.providers;
  if (session.activeProvider) {
    const fresh = cfg.providers.find(p => p.id === session.activeProvider.id);
    if (fresh) session.activeProvider = fresh;
  }
  if (session.modelsProvider) {
    const fresh = cfg.providers.find(p => p.id === session.modelsProvider.id);
    if (fresh) session.modelsProvider = fresh;
  }
}

const PROVIDER_KEY_FIELD = {
  xkiro: 'xkiroKey',
  agentrouter: 'agentrouterKey',
  openrouter: 'openrouterKey',
  selora: 'seloraKey',
  experiential: 'experientialKey',
  tokenharbor: 'tokenharborKey',
  tookenclub: 'tookenclubKey',
};

const PROVIDER_LABEL = {
  xkiro: 'xKiro',
  agentrouter: 'AgentRouter',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  selora: 'Selora',
  experiential: 'Experiential Labs',
  tokenharbor: 'Token Harbor',
  tookenclub: 'Tooken Club',
};

async function removeDialogKey() {
  const $sel = $id('dlg-provider');
  const dlgProvider = $sel ? $sel.value : 'xkiro';
  const label = PROVIDER_LABEL[dlgProvider] || dlgProvider;
  if (!confirm('Удалить сохранённый ключ ' + label + '? Запросы к провайдеру станут недоступны.'))
    return;
  if ($dlgRemove) $dlgRemove.disabled = true;
  // Ждём подтверждения записи: раньше диалог закрывался сразу, а PUT
  // мог ещё не завершиться — ключ возвращался после перезагрузки (P3-7).
  const field = PROVIDER_KEY_FIELD[dlgProvider] || 'xkiroKey';
  const res = await vaultSet(field, '');
  if ($dlgRemove) $dlgRemove.disabled = false;
  if (!res || res.ok === false) return;
  await refreshProviderFlags();
  $dlg.close();
  emit('settings:changed');
}

export function initSettingsDialog() {
  $dlg = $id('dlg');
  $dlgKey = $id('dlg-key');
  $dlgProviderAddFields = $id('dlg-provider-add-fields');
  $dlgProviderFields = $id('dlg-provider-form');
  $dlgArKey = $id('dlg-agentrouter-key');
  $dlgOrKey = $id('dlg-openrouter-key');
  $dlgDeepSeekKey = $id('dlg-deepseek-key');
  $dlgSeloraKey = $id('dlg-selora-key');
  $dlgExperientialKey = $id('dlg-experiential-key');
  $dlgTokenHarborKey = $id('dlg-tokenharbor-key');
  $dlgTookenclubKey = $id('dlg-tookenclub-key');
  $dlgArUser = $id('dlg-agentrouter-user');
  $dlgArReleases = $id('dlg-agentrouter-releases');
  $dlgToggle = $id('dlg-toggle');
  $dlgArToggle = $id('dlg-agentrouter-toggle');
  $dlgOrToggle = $id('dlg-openrouter-toggle');
  $dlgDeepSeekToggle = $id('dlg-deepseek-toggle');
  $dlgSeloraToggle = $id('dlg-selora-toggle');
  $dlgExperientialToggle = $id('dlg-experiential-toggle');
  on($id('dlg-tokenharbor-toggle'), 'click', () => {
    if ($dlgTokenHarborKey)
      $dlgTokenHarborKey.type = $dlgTokenHarborKey.type === 'password' ? 'text' : 'password';
  });

  on($id('dlg-tookenclub-toggle'), 'click', () => {
    if ($dlgTookenclubKey)
      $dlgTookenclubKey.type = $dlgTookenclubKey.type === 'password' ? 'text' : 'password';
  });
  $dlgRemove = $id('dlg-remove');
  if (!$dlg) return; // диалог есть на всех страницах, но проверимся
  providerAccountMode = false;

  on($id('setup-open-settings'), 'click', () => {
    const btn = $id('btn-settings');
    if (btn) btn.click();
  });

  on($id('btn-settings'), 'click', openDialog);

  on($id('dlg-open-aliases'), 'click', () => {
    const editor = $id('dlg-aliases-editor');
    if (!editor) return;
    renderAliasRows();
    editor.showModal();
  });
  on($id('dlg-aliases-close'), 'click', () => $id('dlg-aliases-editor')?.close());
  on($id('dlg-alias-add'), 'click', addAliasRow);

  // Переключение полей провайдера в настройках
  on($id('dlg-provider'), 'change', () => {
    const $sel = $id('dlg-provider');
    if (!$sel) return;
    vaultSet('dlgProvider', $sel.value);
    if (providerAccountMode && $dlgProviderAddFields) $dlgProviderAddFields.hidden = false;
    renderDlgProviderFields();
  });
  on($id('dlg-provider-add'), 'click', () => openProviderEditor(null, null));

  on($dlgToggle, 'click', () => {
    $dlgKey.type = $dlgKey.type === 'password' ? 'text' : 'password';
  });

  // Показать/скрыть access-токен AgentRouter
  on($dlgArToggle, 'click', () => {
    if ($dlgArKey) $dlgArKey.type = $dlgArKey.type === 'password' ? 'text' : 'password';
  });

  // Показать/скрыть ключ OpenRouter
  on($dlgOrToggle, 'click', () => {
    if ($dlgOrKey) $dlgOrKey.type = $dlgOrKey.type === 'password' ? 'text' : 'password';
  });

  // Показать/скрыть ключ DeepSeek
  on($dlgDeepSeekToggle, 'click', () => {
    if ($dlgDeepSeekKey)
      $dlgDeepSeekKey.type = $dlgDeepSeekKey.type === 'password' ? 'text' : 'password';
  });

  // Показать/скрыть ключ Selora
  on($dlgSeloraToggle, 'click', () => {
    if ($dlgSeloraKey) $dlgSeloraKey.type = $dlgSeloraKey.type === 'password' ? 'text' : 'password';
  });

  on($dlgExperientialToggle, 'click', () => {
    if ($dlgExperientialKey)
      $dlgExperientialKey.type = $dlgExperientialKey.type === 'password' ? 'text' : 'password';
  });

  on($id('dlg-th-ar-release'), 'change', updateArNotifyPermissionHint);
  on($id('dlg-th-ar-notify-enable'), 'click', () => enableArBrowserNotify(showResult));

  on($id('dlg-ag-login'), 'click', agLogin);
  on($id('dlg-ag-paste-btn'), 'click', agPaste);

  // Enter в поле вставки = «Применить»
  on($id('dlg-ag-paste'), 'keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const $btn = $id('dlg-ag-paste-btn');
      if ($btn) $btn.click();
    }
  });

  // Табы разделов: клик + стрелки (паттерн ARIA tabs)
  for (const t of DLG_TABS) {
    on($id(t.tab), 'click', () => selectDlgTab(t.tab));
  }
  on($dlg.querySelector('.dlg-tabs'), 'keydown', onDlgTabsKeydown);
  on($id('dlg-save-aliases'), 'click', saveAliasSettings);

  // Enter в поле ввода = «сохранить» текущего раздела, а не закрыть диалог
  on($dlg, 'keydown', e => {
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (!t || (t.tagName !== 'INPUT' && t.tagName !== 'SELECT')) return;
    if (t.id === 'dlg-ag-paste') return; // у поля вставки своя обработка
    const panel = t.closest('.dlg-panel');
    if (!panel) return;
    const rec = DLG_TABS.find(x => x.panel === panel.id);
    // Формы, живущие в модалках (провайдер, имена), сохраняются своей кнопкой
    if (panel.id === 'dlg-panel-provider' || panel.id === 'dlg-panel-aliases') return;
    const $btn = rec ? $id(rec.save) : null;
    if ($btn && !$btn.hidden) {
      e.preventDefault();
      $btn.click();
    }
  });

  // Кнопка сохранения своего раздела (редактор провайдера — своя кнопка,
  // её обработчик вешается при создании окна)
  const SAVE_HANDLERS = {
    'dlg-save-omni': saveOmniSettings,
    'dlg-save-notifications': saveNotificationSettings,
    'dlg-save-aliases': saveAliasSettings,
  };
  for (const [id, handler] of Object.entries(SAVE_HANDLERS)) {
    on($id(id), 'click', handler);
  }

  on($dlgRemove, 'click', removeDialogKey);
}
