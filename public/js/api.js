/**
 * Typed-style Vanilla JS client for the GloFAS v5.0 FastAPI backend.
 * Includes in-memory response caching so scrubbing across Days 1–15 is instant.
 */

const API_BASE = "/api/v1";
const riskCache = new Map();
const cellCache = new Map();

async function fetchJson(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      if (body && body.detail) detail = body.detail;
    } catch (_) {}
    throw new Error(detail);
  }
  return response.json();
}

export async function getForecastMetadata() {
  return fetchJson(`${API_BASE}/forecast/metadata`);
}

export async function getWmsConfig() {
  return fetchJson(`${API_BASE}/wms/config`);
}

export async function getForecastRisk({ day, window, returnPeriod, resolution, minProb }) {
  const params = new URLSearchParams();
  if (window) {
    params.set("window", window);
  } else if (day != null) {
    params.set("day", String(day));
  }
  params.set("return_period", returnPeriod || "composite");
  params.set("resolution", String(resolution || 4));
  params.set("min_prob", String(minProb != null ? minProb : 10));

  const cacheKey = params.toString();
  if (riskCache.has(cacheKey)) {
    return riskCache.get(cacheKey);
  }

  const data = await fetchJson(`${API_BASE}/forecast/risk?${cacheKey}`);
  riskCache.set(cacheKey, data);
  return data;
}

export async function getCellTimeSeries(h3Index, resolution = 4) {
  const key = `${resolution}:${h3Index}`;
  if (cellCache.has(key)) {
    return cellCache.get(key);
  }
  const data = await fetchJson(`${API_BASE}/forecast/cell/${encodeURIComponent(h3Index)}?resolution=${resolution}`);
  cellCache.set(key, data);
  return data;
}
