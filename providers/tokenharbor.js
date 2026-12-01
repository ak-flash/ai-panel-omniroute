'use strict';

// Token Harbor — OpenAI-compatible gateway.
// Models: GET /v1/models. Allowance: GET /api/cli/free-tier.

const { createProviderClient, bearerAuth } = require('../src/provider-client');
const { getDescriptor } = require('../src/provider-descriptors');

const descriptor = getDescriptor('tokenharbor');
const DEFAULT_URL = 'https://tokenharbor.ai';
const REQUEST_TIMEOUT_MS = 20000;

function createTokenHarborProvider(config = {}) {
  const name = config.name || descriptor.name;
  const apiKey = config.apiKey || '';
  const client = createProviderClient({
    name: descriptor.name,
    upstream: config.url || DEFAULT_URL,
    auth: bearerAuth(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    log: config.log,
    debug: config.debug === true,
    fetchImpl: config.fetchImpl,
  });
  const authScheme = 'authorization';
  const buildHeaders = key => bearerAuth().buildHeaders({ key });
  const apiGet = (pathname, key = '') => client.get(pathname, { credential: { key: key || apiKey } });

  async function getUsage(key = '') {
    const result = await apiGet('/api/cli/free-tier', key);
    if (result.status === 401) return { status: 401, data: { error: 'unauthorized', message: 'Token Harbor не принял ключ' } };
    if (result.status !== 200) return result;
    const d = result.data || {};
    const usedPct = Number(d.used_pct);
    const planUsedPct = Number(d.plan_used_pct);
    const limit = Number(d.limit);
    const used = Number(d.used);
    // Окно недельное (7 дней). Поля ниже в разных версиях API называются
    // по-разному, поэтому берём первое найденное.
    const window = {
      kind: 'week',
      used_pct: Number.isFinite(usedPct) ? usedPct : null,
      plan_used_pct: Number.isFinite(planUsedPct) ? planUsedPct : null,
      used: Number.isFinite(used) ? used : null,
      limit: Number.isFinite(limit) ? limit : null,
      reset_at: d.reset_at || d.window_reset_at || d.resets_at || null,
      period_ends_at: d.period_ends_at || null,
      on_plan: d.on_plan === true,
      plan_exhausted: d.plan_exhausted === true,
      exhausted: d.exhausted === true,
      resets_in_sec: (() => {
        const candidates = [d.resets_in_sec, d.reset_in_sec, d.window_resets_in_sec];
        for (const v of candidates) {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0) return n;
        }
        return null;
      })(),
    };
    return {
      status: 200,
      data: {
        plan: d.plan_name || null,
        on_plan: d.on_plan === undefined ? null : d.on_plan === true,
        windows: [window],
        allowance: d,
      },
    };
  }

  async function getModels(key = '') {
    const result = await apiGet('/v1/models', key);
    if (result.status === 401) return { status: 401, data: { error: 'unauthorized', message: 'Token Harbor не принял ключ' } };
    if (result.status !== 200) return result;
    const rows = Array.isArray(result.data) ? result.data : (result.data && result.data.data) || [];
    const models = rows.filter(m => m && m.id).map(m => {
      const p = m.pricing || {};
      const input = Number(p.input_per_1m ?? p.prompt_per_1m ?? (p.prompt != null ? Number(p.prompt) * 1e6 : NaN));
      const output = Number(p.output_per_1m ?? p.completion_per_1m ?? (p.completion != null ? Number(p.completion) * 1e6 : NaN));
      return { id: m.id, display_name: m.name || m.id, owned_by: m.owned_by, context_length: m.context_length || m.context_window, access_tier: /:free$/.test(m.id) ? 'free' : 'paid', pricing: { input: Number.isFinite(input) ? input : null, output: Number.isFinite(output) ? output : null } };
    });
    return { status: 200, data: { data: models } };
  }

  return { id: 'tokenharbor', name, site: descriptor.site, upstream: client.upstream, apiKey, authScheme, buildHeaders, getUsage, getModels };
}

module.exports = { createTokenHarborProvider };
