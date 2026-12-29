'use strict';

// ============================================================
// Encrypted store панели — фасад над компонентами:
//   crypto.js       — AES-256-GCM шифрование значений (формат v1);
//   master-key.js   — источник master-ключа (явный → файл → генерация);
//   persistence.js  — sql.js и атомарная запись на диск.
//
// Гарантии:
//   - master-ключ проверяется при открытии: проверочная запись
//     __verify содержит известную строку под текущим ключом; для
//     legacy-баз без неё ключ подтверждается самими данными.
//     Неверный ключ (wrong_key) и повреждение (corrupted) не
//     маскируются под «нет данных»;
//   - запись ограничена allowlist (STORE_KEYS) — произвольное имя
//     ключа через публичный API записать нельзя;
//   - setMany() — батч-транзакция: либо все ключи, либо ни один;
//   - flush() дожидается записи на диск, close() освобождает базу;
//   - сбой записи не теряет изменения: очередь повторяет запись,
//     состояние видно через status() (→ /api/ready).
//
// Бэкап, восстановление и ротация ключа — README, раздел «Эксплуатация».
// ============================================================

const { StoreError, encryptValue, decryptValue } = require('./crypto');

const STORE_SCHEMA_VERSION = 2;
const { resolveMasterKey } = require('./master-key');
const { openDatabase, createPersistQueue } = require('./persistence');
const { createAccountStore } = require('./accounts');
const { PROVIDER_CREDENTIAL_STORE_KEYS } = require('../provider-descriptors');

const SEE_OPERATIONS = '(см. README, раздел «Эксплуатация»)';

// Внутренняя проверочная запись: известная строка, зашифрованная
// master-ключом. Не расшифровывается → ключ неверный.
const VERIFY_KEY = '__verify';
const VERIFY_MAGIC = 'ai-panel-store-ok';

// Ключ, под которым хранится имя активного аккаунта (RFC-0003).
// Добавлен в allowlist, чтобы не падать на unknown_key при миграции.
const ACTIVE_ACCOUNT_KEY = 'activeAccount';

// Allowlist ключей панели (схема хранилища). Писать можно только их;
// чтение (snapshot) остаётся терпимым к унаследованным записям.
// Ключи секретов провайдеров приходят из дескрипторов (P2-1): новый
// провайдер не требует правки схемы хранилища.
const STORE_KEYS = [
  ...PROVIDER_CREDENTIAL_STORE_KEYS,
  'omniUrl',
  'omniUrls',
  'omniKey',
  'agRefreshToken',
  'agProject',
  'agEmail',
  'aliases',
  'comboActive',
  'dlgProvider',
  'dlgTab',
  'modelsProvider',
  'agentrouterDayBalance',
  'deepseekDayBalance',
  'tookenclubDayBalance',
  'agentrouterReleaseHoursUtc',
  'notificationThresholds',
  'comboDisabled',
  ACTIVE_ACCOUNT_KEY,
];

const UPSERT_SQL =
  'INSERT INTO kv (key, value) VALUES (?, ?) ' +
  'ON CONFLICT(key) DO UPDATE SET value = excluded.value';

function readRows(db, sql, params) {
  const res = db.exec(sql, params);
  return res.length ? res[0].values : [];
}

/**
 * Создаёт готовое хранилище (async — sql.js инициализируется асинхронно).
 * opts:
 *   dbPath    — путь к файлу SQLite (обязателен для файловой базы;
 *               в приложении — config.dbPath из src/config.js)
 *   keyPath   — путь к файлу master-ключа (по умолчанию <dbPath>.key)
 *   memory    — true для in-memory базы (тесты): диск не используется
 *   masterKey — явный master-ключ (AIPANEL_MASTER_KEY, тесты, ротация);
 *               иначе файл <db>.key или генерация
 *   logger    — куда писать предупреждения (сбой записи, миграции)
 *   persistRetryDelaysMs — паузы повторов записи (тесты)
 *
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {string} [opts.keyPath]
 * @param {boolean} [opts.memory]
 * @param {string} [opts.masterKey]
 * @param {*} [opts.logger]
 * @param {number[]} [opts.persistRetryDelaysMs]
 */
async function createStore({
  dbPath,
  keyPath,
  memory = false,
  masterKey: explicitKey,
  logger = console,
  persistRetryDelaysMs,
} = {}) {
  const inMemory = Boolean(memory);
  const fileDb = !inMemory;
  if (fileDb && !dbPath) {
    throw new StoreError('bad_config', 'Не задан путь к файлу хранилища (dbPath)');
  }

  const resolvedDbPath = fileDb ? dbPath : null;
  const resolvedKeyPath = fileDb && !explicitKey ? keyPath || resolvedDbPath + '.key' : null;

  const masterKey = resolveMasterKey({
    keyPath: resolvedKeyPath,
    inMemory,
    masterKey: explicitKey,
  });

  const { db } = await openDatabase({ dbPath: resolvedDbPath, inMemory });
  db.run('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.run(
    'CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER NOT NULL, updated_at INTEGER NOT NULL)'
  );
  const schemaRows = readRows(db, 'SELECT version FROM schema_meta LIMIT 1');
  if (!schemaRows.length) {
    db.run('INSERT INTO schema_meta (version, updated_at) VALUES (?, ?)', [
      STORE_SCHEMA_VERSION,
      Date.now(),
    ]);
  } else if (Number(schemaRows[0][0]) !== STORE_SCHEMA_VERSION) {
    throw new StoreError(
      'unsupported_schema',
      'Неподдерживаемая версия схемы хранилища: ' +
        schemaRows[0][0] +
        ' (ожидается ' +
        STORE_SCHEMA_VERSION +
        '). Обновите приложение или восстановите совместимый backup.'
    );
  }
  const warn = (...args) => {
    if (logger && typeof logger.warn === 'function') logger.warn(...args);
  };
  const queue = createPersistQueue({
    db,
    dbPath: /** @type {string|undefined} */ (resolvedDbPath ?? undefined),
    inMemory,
    retryDelaysMs: persistRetryDelaysMs,
    onError: /** @type {(err: unknown) => void} */ (
      err =>
        warn('[store] не удалось записать базу на диск, повторю позже', {
          event: 'store_flush_failed',
          reason:
            err && /** @type {Error} */ (err).message
              ? String(/** @type {Error} */ (err).message)
              : 'unknown',
        })
    ),
    onRecover: failures =>
      warn('[store] запись базы на диск восстановлена', {
        event: 'store_flush_recovered',
        failures,
      }),
  });

  // ---------- Multi-Account Credentials (RFC-0003) ----------
  // Создаём аккаунт-стор и мигрируем legacy-ключи в аккаунт 'default',
  // если это первая инициализация. Делаем это до assertOpen-логики.
  const legacySnapshot = (() => {
    try {
      const rows = readRows(db, 'SELECT key, value FROM kv');
      const out = {};
      for (const [k, v] of rows) {
        if (k === VERIFY_KEY) continue;
        const r = decryptValue(masterKey, v);
        if (r.ok) out[k] = r.value;
      }
      return out;
    } catch {
      return {};
    }
  })();

  const accountStore = createAccountStore({
    db,
    queue,
    masterKey,
    ensureSchema: () => {
      db.run(
        'CREATE TABLE IF NOT EXISTS credentials (' +
          'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
          'account_name TEXT NOT NULL, ' +
          'provider_id TEXT NOT NULL, ' +
          'credential_type TEXT NOT NULL, ' +
          'encrypted_value TEXT NOT NULL, ' +
          'created_at INTEGER NOT NULL, ' +
          'updated_at INTEGER NOT NULL, ' +
          'UNIQUE(account_name, provider_id, credential_type)' +
          ')'
      );
      db.run('CREATE INDEX IF NOT EXISTS idx_credentials_account ON credentials(account_name)');
    },
    hasLegacyCredential: () =>
      Boolean(
        legacySnapshot.xkiroKey ||
        legacySnapshot.agentrouterKey ||
        legacySnapshot.omniUrl ||
        legacySnapshot.agRefreshToken
      ),
    migrateFromLegacy: () => legacySnapshot,
    getActiveAccountName: async () => {
      try {
        const v = await get(ACTIVE_ACCOUNT_KEY);
        return v || 'default';
      } catch {
        return 'default';
      }
    },
    setActiveAccountName: async name => {
      if (typeof name !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(name)) {
        throw new StoreError('invalid_account_name', 'Имя активного аккаунта недопустимо');
      }
      await set(ACTIVE_ACCOUNT_KEY, name);
    },
  });

  // Запускаем миграцию, если она ещё не выполнена
  try {
    await accountStore.migrateFromLegacyIfNeeded();
  } catch (err) {
    // Миграция не критична — продолжаем без неё
    warn('[store] миграция legacy-ключей пропущена', {
      event: 'store_legacy_migration_skipped',
      reason:
        err && /** @type {Error} */ (err).message
          ? String(/** @type {Error} */ (err).message)
          : 'unknown',
    });
  }

  // ---------- Проверка целостности и master-ключа при открытии ----------
  // Неверный ключ не расшифровывает ни одну запись разом; повреждение
  // бьёт по части записей — по этому и различаем wrong_key / corrupted.
  const rows = readRows(db, 'SELECT key, value FROM kv');
  /** @type {{key: string, reason: string}[]} */
  const failures = [];
  for (const [key, payload] of rows) {
    const res = decryptValue(masterKey, payload);
    if (res.ok === false) {
      failures.push({ key: /** @type {string} */ (key), reason: res.reason });
    }
  }

  if (rows.length === 0) {
    // Свежая база — создаём проверочную запись
    db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [
      VERIFY_KEY,
      encryptValue(masterKey, VERIFY_MAGIC),
    ]);
    await queue.persist();
  } else {
    const verifyFailure = failures.find(f => f.key === VERIFY_KEY);
    if (verifyFailure) {
      if (verifyFailure.reason === 'format') {
        throw new StoreError(
          'corrupted',
          'Проверочная запись хранилища повреждена — восстановите базу из бэкапа ' + SEE_OPERATIONS
        );
      }
      if (failures.length === rows.length) {
        throw new StoreError(
          'wrong_key',
          'Master key не подходит к базе: ни одна запись не расшифровывается. Проверьте AIPANEL_MASTER_KEY / файл <db>.key ' +
            SEE_OPERATIONS
        );
      }
      throw new StoreError(
        'corrupted',
        'Проверочная запись не расшифровывается, хотя данные читаются — база повреждена, восстановите из бэкапа ' +
          SEE_OPERATIONS
      );
    }

    if (failures.length > 0) {
      const names = failures.map(f => '«' + f.key + '»').join(', ');
      throw new StoreError(
        'corrupted',
        failures.length +
          ' записей базы повреждены (' +
          names +
          ') — восстановите из бэкапа ' +
          SEE_OPERATIONS
      );
    }

    const verifyRow = rows.find(([key]) => key === VERIFY_KEY);
    if (!verifyRow) {
      // Legacy-база до введения проверочной записи: ключ подтверждён
      // тем, что все данные расшифровались — добавляем запись (миграция)
      db.run('INSERT INTO kv (key, value) VALUES (?, ?)', [
        VERIFY_KEY,
        encryptValue(masterKey, VERIFY_MAGIC),
      ]);
      await queue.persist();
    } else {
      const magic = decryptValue(masterKey, verifyRow[1]);
      if (!magic.ok || magic.value !== VERIFY_MAGIC) {
        throw new StoreError(
          'corrupted',
          'Проверочная запись не совпадает с ожидаемой — база повреждена ' + SEE_OPERATIONS
        );
      }
    }
  }

  // ---------- API ----------
  let closed = false;
  function assertOpen() {
    if (closed) throw new StoreError('store_closed', 'Хранилище закрыто — операция невозможна');
  }

  function assertKnownKey(key) {
    if (!STORE_KEYS.includes(key)) {
      throw new StoreError(
        'unknown_key',
        'Неизвестный ключ хранилища: «' + key + '». Разрешены только ключи панели (STORE_KEYS)'
      );
    }
  }

  function applyRow(key, value) {
    if (value === '') {
      db.run('DELETE FROM kv WHERE key = ?', [key]);
    } else {
      db.run(UPSERT_SQL, [key, encryptValue(masterKey, value)]);
    }
  }

  async function get(key) {
    assertOpen();
    if (key === VERIFY_KEY) return null; // внутренняя запись наружу не отдаётся
    const found = readRows(db, 'SELECT value FROM kv WHERE key = ?', [key]);
    if (!found.length) return null;
    const res = decryptValue(masterKey, found[0][0]);
    if (!res.ok)
      throw new StoreError('corrupted', 'Запись «' + key + '» повреждена ' + SEE_OPERATIONS);
    return res.value;
  }

  async function set(key, value) {
    assertOpen();
    assertKnownKey(key);
    applyRow(key, value == null ? '' : String(value));
    await queue.persist();
  }

  /** Батч-запись: все ключи валидируются до применения, пишутся разом
   * одним экспортом — частичного набора настроек не бывает. */
  async function setMany(entries) {
    assertOpen();
    const list = [];
    for (const [key, value] of entries) {
      assertKnownKey(key);
      list.push([key, value == null ? '' : String(value)]);
    }
    if (!list.length) return;
    for (const [key, value] of list) applyRow(key, value);
    await queue.persist();
  }

  async function snapshot() {
    assertOpen();
    const out = {};
    for (const [key, payload] of readRows(db, 'SELECT key, value FROM kv')) {
      if (key === VERIFY_KEY) continue;
      const res = decryptValue(masterKey, payload);
      if (!res.ok)
        throw new StoreError('corrupted', 'Запись «' + key + '» повреждена ' + SEE_OPERATIONS);
      out[key] = res.value;
    }
    return out;
  }

  /** Дожидается, что все изменения попали на диск. */
  async function flush() {
    assertOpen();
    await queue.flush();
  }

  /** Сбрасывает изменения и закрывает базу. Идемпотентен. */
  async function close() {
    if (closed) return;
    closed = true;
    await queue.close();
  }

  /** Готовность хранилища: открыто и последние изменения на диске. */
  function status() {
    const persist = queue.status();
    return { open: !closed, persisted: persist.ok, ...persist };
  }

  return {
    ready: Promise.resolve(),
    get,
    set,
    setMany,
    snapshot,
    flush,
    close,
    status,
    accounts: accountStore,
    _masterKey: masterKey,
  };
}

module.exports = {
  createStore,
  STORE_KEYS,
  STORE_SCHEMA_VERSION,
  StoreError,
  ACTIVE_ACCOUNT_KEY,
};
