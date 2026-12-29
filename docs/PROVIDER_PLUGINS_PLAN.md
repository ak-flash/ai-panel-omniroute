# План: провайдеры как пакеты-плагины

## Цель

Новый провайдер = одна папка-плагин `providers/<id>/`, без правок маршрутов, трекеров, фронтенда и списков id. Реестр и дескрипторы — один источник правды.

## 1. Формат плагина — папка `providers/<id>/`

```
providers/tookenclub/
  index.js        // export { descriptor, create }  (обязательный контракт)
  adapter.js      // только парсинг upstream → { status, data }
  hooks.js        // опционально: afterUsage, daily-snapshot
```

`descriptor` — манифест плагина (сейчас лежит отдельно в `src/provider-descriptors.js`):

- паспорт: `id, name, site, storeKey, userField, credentials, authScheme, apiKeyHeader`
- `capabilities`: `windows, models, balance, codingRatings, daily, pool`
- `ui`: `label, noun, hasKeyFlag, showsBalance, planPrefix, hint401, icon`
- `hooks`: ссылки на серверные хуки вместо `if (id === '...')`

`src/provider-descriptors.js` превращается в фасад, который строит `DESCRIPTORS/PROVIDER_IDS/...` из зарегистрированных плагинов (экспорты сохранить — потребители не меняются).

## 2. Реестр с автообнаружением

`providers/index.js`:

- сканирует `providers/*/index.js` (сейчас ручной `FACTORIES` + 8 require — точка дублирования);
- валидирует контракт (`descriptor.id === dir`, есть `create`, поля манифеста);
- `loadProviders(opts)` и `FACTORIES` остаются совместимыми (opts: `url`, `apiKey`, `log`, `debug`, `fetchImpl`);
- один проход даёт и адаптеры, и дескрипторы → `src/provider-descriptors.js` больше не хранит второй список.

## 3. Общая база адаптеров — `src/provider-kit/`

Сейчас каждый адаптер повторяет: `createProviderClient`, таймаут, `bearerAuth`, `buildHeaders`, `apiGet`, обработку 401, `rowsFrom`, `toNumber`, `unwrapData`, сборку возвращаемого объекта с `id/name/site`.

- `createHttpProvider(descriptor, config, handlers)` — клиент, auth, 401, `bad_response`, итоговый объект адаптера;
- пресет `openaiCompatible({ baseUrl, parseUsage, parseModels, pricing })` для `openrouter/deepseek/tookenclub/selora`;
- общие парсеры в `src/provider-kit/parse.js` (`toNumber`, `rowsFrom`, `unwrapData`, `utcDay`, `perMillion`);
- адаптер пишет только `parseUsage/payload` + `parseModels/payload` — дублирование уходит.

## 4. Сервер без ветвлений по id

- `src/routes/providers.js`: убрать `isDailyProvider`, `if (params.id === 'agentrouter'|'deepseek'|'tookenclub')`, `record*Usage` и нормализацию `today_usd` — вместо этого `descriptor.capabilities.daily` и `hooks.afterUsage(result, ctx)` из плагина. Ключ кеша/дата суток — из capability.
- `src/app.js`: три хардкод-трекера (`tracker`, `deepseekTracker`, `tookenclubTracker`) и проверка readiness → цикл по плагинам с `hooks.tracker`/`daily`; `start/snapshot/stop` обобщаются.
- `src/store/accounts.js`, `src/store/index.js`, `src/routes/config.js` уже выводят списки из дескрипторов — оставить, они автоматически подхватят плагины.

## 5. Фронтенд без таблиц id

- Добавить в `/api/config` (или `/api/providers`) каталог провайдеров из манифестов: `descriptor.ui` + capability.
- `public/js/provider-key-check.js`: `PROVIDER_KEY_CHECKS` (таблица на каждого провайдера) → данные из каталога, в коде остаётся только общая логика проверки.
- `public/js/settings.js`, `partials.js`, `pages/index.js`, `icons.js`, `dialog.js`, `combo-recent-format.js`, `combo-test.js` (`DIRECT_PROVIDER_IDS`): убрать перечисления id, рендер по каталогу; иконки — по `ui.icon` с fallback.
- `public/index.html` — только общие контейнеры, без полей конкретных провайдеров.

## 6. Контракт, тесты, генератор

- Расширить `test/unit/provider-contract.test.js`: у каждого плагина есть манифест + фабрика + тест; `descriptor` совпадает с полями адаптера; UI-поля обязательные; README-строка (уже проверяет `scripts/check-docs.js`).
- `scripts/add-provider.js <id>` — генерирует папку, скелет адаптера на пресете, заглушку юнит-теста и строку README.
- Сохранить пороги покрытия (`96/89/93`), т.к. новый kit тоже в `src/**`.

## 7. Порядок миграции (каждый шаг — зелёные тесты)

1. Вынести `src/provider-kit/` и переписать на него 2 адаптера (deepseek, tookenclub) без смены поведения.
2. Переехать в `providers/<id>/` с манифестами все 8; `DESCRIPTORS` становится фасадом; `storeKey/credentials` не менять (совместимость БД).
3. Заменить id-ветвления в `routes/providers.js` и `app.js` на `capabilities`/`hooks`; обобщить трекеры.
4. Отдать каталог API и перевести фронтенд (по одному модулю: key-check → settings → partials/cards → combo).
5. Добавить генератор и обновить README/CHANGELOG.

Отдельные npm-пакеты/workspaces для провайдеров — только если нужна внешняя поставка плагинов; на текущем масштабе папка + манифест + контракт дают нужную изоляцию без усложнения сборки.
