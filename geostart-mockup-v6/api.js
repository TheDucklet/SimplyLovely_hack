const geostartApi = (() => {
  const timeoutMs = 15_000;
  const base = (document.documentElement.dataset.api ?? '').trim().replace(/\/+$/u, '');
  const requests = new Map();

  async function fetchJson(path, method, body) {
    let response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        body,
        headers: {
          Accept: 'application/json, application/problem+json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        credentials: 'same-origin',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(
        error.name === 'TimeoutError'
          ? 'ГеоСтарт не ответил за 15 секунд.'
          : 'Нет связи с ГеоСтартом.',
      );
    }
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      const detail = problem?.detail;
      const explanation = Array.isArray(detail)
        ? detail
            .map((item) => item?.msg)
            .filter(Boolean)
            .join('. ')
        : detail;
      const message =
        typeof explanation === 'string' && explanation
          ? explanation
          : response.status === 401
            ? 'ГеоСтарт не разрешил запрос без входа.'
            : `Сервер вернул ошибку ${response.status}.`;
      throw Object.assign(new Error(message), { status: response.status });
    }
    return response.json().catch(() => {
      throw new Error('Сервер вернул нечитаемый ответ.');
    });
  }

  function request(path, { query, data } = {}) {
    const url = query ? `${path}?${new URLSearchParams(query)}` : path;
    const body = data === undefined ? undefined : JSON.stringify(data);
    const key = `${url}\n${body ?? ''}`;
    if (!requests.has(key)) {
      requests.set(
        key,
        fetchJson(url, body === undefined ? 'GET' : 'POST', body).catch((error) => {
          requests.delete(key);
          throw error;
        }),
      );
    }
    return requests.get(key);
  }

  return {
    health: () => request('/api/v1/health'),
    cities: () => request('/api/v1/cities'),
    hexes: (city, niche) => request('/api/v1/hexes', { query: { city, niche } }),
    competitors: (city, niche) => request('/api/v1/competitors', { query: { city, niche } }),
    search: (query, city) => request('/api/v1/search', { query: { q: query, city } }),
    report: (city, niche, lat, lon, premises = {}) =>
      request('/api/v1/report', { data: { city, niche, lat, lon, ...premises } }),
    economics: (data) => request('/api/v2/economics', { data }),
    norms: (city, niche) => request(`/api/v2/norms/${encodeURIComponent(niche)}`, { query: { city } }),
    sensitivity: (data) => request('/api/v2/sensitivity', { data }),
    creditCheck: (data) => request('/api/v2/credit-check', { data }),
    creditProducts: () => request('/api/v2/credit-products'),
    me: () => request('/api/auth/me'),
  };
})();
