export function statusClass(status, hasError) {
  if (hasError) return 'status-err';
  if (status >= 200 && status < 300) return 'status-ok';
  if (status >= 400) return 'status-err';
  return 'status-other';
}

export function extractErrorText(err) {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err.message) return err.message;
  if (err.error) return extractErrorText(err.error);
  if (err.statusText) return err.statusText;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function statusText(row) {
  if (row.active) return '…';
  if (row.error) {
    const detail = extractErrorText(row.error);
    return detail || 'ошибка';
  }
  return String(row.status || '—');
}

/**
 * Сайт провайдера строки лога ('' — если провайдер не найден или у него
 * нет http(s)-адреса). Провайдер ищется по id или имени из /api/config,
 * по алиасам OmniRoute (ID гейтвея → имя, см. «Настройки → Сопоставления»)
 * и без учёта дефисов/подчёркиваний/пробелов: «Tooken-club» = «tookenclub».
 */
export function providerSiteOf(row, providers, aliases) {
  if (!row || !Array.isArray(providers)) return '';
  const norm = v =>
    String(v || '')
      .trim()
      .toLowerCase()
      .replace(/[-_\s]+/g, '');
  // id/имя провайдера панели → его сайт
  const sites = {};
  for (const p of providers) {
    const site = String(p.site || '').trim();
    if (!/^https?:\/\//i.test(site)) continue;
    for (const k of [p.id, p.name]) {
      const n = norm(k);
      if (n && !sites[n]) sites[n] = site;
    }
  }
  const aliasMap = aliases && typeof aliases === 'object' ? aliases : {};
  for (const raw of [row.provider, row.providerDisplay]) {
    const key = norm(raw);
    if (!key) continue;
    if (sites[key]) return sites[key];
    // Алиас OmniRoute (ID гейтвея → имя): «openai-compatible-chat-…» → «tooken-club»
    for (const [omniId, name] of Object.entries(aliasMap)) {
      if (norm(omniId) !== key && norm(name) !== key) continue;
      const site = sites[norm(name)];
      if (site) return site;
    }
  }
  return '';
}

export function pluralRequests(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'запрос';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'запроса';
  return 'запросов';
}
