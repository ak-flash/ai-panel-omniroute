'use strict';

// ============================================================
// Универсальный прокси до upstream вшитых провайдеров:
//   /proxy/...       — активный провайдер (первый в списке)
//   /proxy/<id>/...  — конкретный провайдер по id
// Заголовки авторизации клиента пробрасываются как есть.
// ============================================================

const { AppError } = require('../http');
const { handleProxy } = require('../proxy');

const PROXY_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];

/**
 * @param {{ add: (methods: string[] | string, path: string, handler: Function) => any }} router
 * @param {any} options
 */
function registerProxyRoutes(
  router,
  { providers, activeProvider, logger, debug = false, getProviderCredential = async () => null }
) {
  /**
   * @param {{ req: import('http').IncomingMessage, res: import('http').ServerResponse, url: URL }} ctx
   */
  async function handle({ req, res, url }) {
    if (!activeProvider) throw new AppError(503, 'no_provider', 'Провайдер не настроен');
    let provider = activeProvider;
    let prefix = '/proxy';
    const m = url.pathname.match(/^\/proxy\/([a-z0-9-]+)(?:\/|$)/);
    if (m && providers.some(p => p.id === m[1])) {
      provider = providers.find(p => p.id === m[1]);
      prefix = '/proxy/' + m[1];
    }
    const credential = await getProviderCredential(provider.id);
    // Ключ из активного аккаунта подставляется только если клиент не прислал
    // свой: секреты write-only, и браузер хранит лишь флаг has*Key.
    const extraHeaders = {};
    if (credential && credential.api_key) {
      if (provider.authScheme === 'x-api-key') extraHeaders['x-api-key'] = credential.api_key;
      else extraHeaders.authorization = 'Bearer ' + credential.api_key;
    }
    if (provider.id === 'agentrouter' && credential && credential.user_id) {
      extraHeaders['x-agentrouter-user-id'] = credential.user_id;
    }
    return handleProxy(req, res, url, {
      prefix,
      upstream: provider.upstream,
      logger,
      debug,
      extraHeaders,
      authScheme: provider.authScheme,
    });
  }

  router.add(PROXY_METHODS, '/proxy', handle);
  router.add(PROXY_METHODS, '/proxy/*', handle);
}

module.exports = { registerProxyRoutes };
