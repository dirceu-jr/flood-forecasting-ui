/**
 * Flood Forecasting South America (GloFAS v5.0) — Vanilla JS Application.
 *
 * Sections:
 *   0. Internationalization helpers (dictionaries live in ./i18n.js)
 *   1. API Client & In-Memory Cache
 *   2. Timezone-Safe Date Formatting
 *   3. Geographic Flood Zone Canvas Layer (Leaflet L.Layer)
 *   4. Leaflet Map Controller (H3 Hexes, Flood Zones, GloFAS OGC WMS-T, Basemaps)
 *   5. Forecast Timeline Controller
 *   6. H3 Cell Detail Drawer & SVG Trajectory Chart
 *   7. Application Bootstrap & UI Controls
 */

import { cellToBoundary } from "https://cdnjs.cloudflare.com/ajax/libs/h3-js/4.5.0/h3-js.es.min.js";
import { HTML_LANG, LOCALE_BY_LANG, TRANSLATIONS } from "./i18n.js";

/* =========================================================================
 * 0. Internationalization (English, Portuguese, Spanish)
 * ========================================================================= */

function detectInitialLanguage() {
  try {
    const saved = localStorage.getItem("lang");
    if (saved && TRANSLATIONS[saved]) return saved;
  } catch (_) {}

  const candidates = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language || "en"];

  for (const raw of candidates) {
    const code = String(raw || "").toLowerCase().slice(0, 2);
    if (TRANSLATIONS[code]) return code;
  }
  return "en";
}

let currentLang = detectInitialLanguage();

function currentLocale() {
  return LOCALE_BY_LANG[currentLang] || "en-US";
}

function t(key, vars) {
  const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.en;
  let str = dict[key] != null ? dict[key] : (TRANSLATIONS.en[key] != null ? TRANSLATIONS.en[key] : key);
  if (vars) {
    for (const k of Object.keys(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, "g"), String(vars[k]));
    }
  }
  return str;
}

function translateBasin(basinName) {
  return t(`basin.${basinName}`) !== `basin.${basinName}` ? t(`basin.${basinName}`) : basinName;
}

function translateSeverity(severity) {
  return t(`severity.${severity}`);
}

function formatNumber(n) {
  return Math.round(n).toLocaleString(currentLocale());
}

/* =========================================================================
 * 1. API Client & In-Memory Cache
 * ========================================================================= */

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

async function getForecastMetadata() {
  return fetchJson(`${API_BASE}/forecast/metadata`);
}

async function getWmsConfig() {
  return fetchJson(`${API_BASE}/wms/config`);
}

async function getForecastRisk({ day, window: win, returnPeriod, resolution, minProb }) {
  const params = new URLSearchParams();
  if (win) {
    params.set("window", win);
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

async function getCellTimeSeries(h3Index, resolution = 4) {
  const key = `${resolution}:${h3Index}`;
  if (cellCache.has(key)) {
    return cellCache.get(key);
  }
  const data = await fetchJson(`${API_BASE}/forecast/cell/${encodeURIComponent(h3Index)}?resolution=${resolution}`);
  cellCache.set(key, data);
  return data;
}

/* =========================================================================
 * 2. Timezone-Safe Date Formatting (Locale-Aware)
 * ========================================================================= */

let longDateFmt;
let mediumDateFmt;
let shortDateFmt;
let utcDateTimeFmt;

function rebuildDateFormatters() {
  const locale = currentLocale();
  longDateFmt = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  mediumDateFmt = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  shortDateFmt = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  utcDateTimeFmt = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

rebuildDateFormatters();

function toUtcCalendarDate(isoDate) {
  if (!isoDate || typeof isoDate !== "string") return null;
  if (typeof Temporal !== "undefined" && Temporal && Temporal.PlainDate) {
    const plain = Temporal.PlainDate.from(isoDate.slice(0, 10));
    return new Date(plain.toZonedDateTime("UTC").epochMilliseconds);
  }
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d));
}

function formatCalendarDate(isoDate) {
  const dt = toUtcCalendarDate(isoDate);
  if (!dt) return isoDate || "—";
  return longDateFmt.format(dt);
}

function formatShortDate(isoDate) {
  const dt = toUtcCalendarDate(isoDate);
  if (!dt) return isoDate || "";
  return shortDateFmt.format(dt);
}

function formatDateRange(startIso, endIso) {
  const start = toUtcCalendarDate(startIso);
  const end = toUtcCalendarDate(endIso);
  if (!start || !end) return startIso || "—";
  if (typeof mediumDateFmt.formatRange === "function") {
    return mediumDateFmt.formatRange(start, end);
  }
  return `${mediumDateFmt.format(start)} – ${mediumDateFmt.format(end)}`;
}

function formatForecastRunUtc(forecastDateIso) {
  const dt = toUtcCalendarDate(forecastDateIso);
  if (!dt) return forecastDateIso || "—";
  return utcDateTimeFmt.format(dt);
}

/* =========================================================================
 * 3. Geographic Flood Zone Canvas Layer
 * ========================================================================= */

const METERS_PER_PIXEL_EQUATOR_Z0 = 156543.03392;
const RADIUS_METERS_BY_RES = {
  4: 28500,
  5: 11800,
};

class GeographicFloodZoneLayer extends L.Layer {
  constructor(options = {}) {
    super(options);
    this._cells = [];
    this._resolution = 4;
    this._returnPeriod = "composite";
    this._isDark = false;
    this._canvas = null;
    this._ctx = null;
    this._buffer = document.createElement("canvas");
    this._bufCtx = this._buffer.getContext("2d");
  }

  onAdd(map) {
    this._map = map;
    this._canvas = L.DomUtil.create("canvas", "leaflet-layer flood-zone-canvas");
    this._canvas.style.pointerEvents = "none";
    this._canvas.style.position = "absolute";
    this._ctx = this._canvas.getContext("2d");

    const animated = map.options.zoomAnimation && L.Browser.any3d;
    L.DomUtil.addClass(this._canvas, `leaflet-zoom-${animated ? "animated" : "hide"}`);

    map.getPanes().overlayPane.appendChild(this._canvas);
    this._applyThemeClass();

    map.on("moveend zoomend resize viewreset", this._reset, this);
    if (animated) {
      map.on("zoomanim", this._animateZoom, this);
    }

    this._reset();
  }

  onRemove(map) {
    map.off("moveend zoomend resize viewreset", this._reset, this);
    map.off("zoomanim", this._animateZoom, this);
    if (this._canvas && this._canvas.parentNode) {
      this._canvas.parentNode.removeChild(this._canvas);
    }
    this._canvas = null;
    this._ctx = null;
    this._map = null;
  }

  setData(cells, { resolution = 4, returnPeriod = "composite" } = {}) {
    this._cells = cells || [];
    this._resolution = resolution;
    this._returnPeriod = returnPeriod;
    if (this._map) {
      this._redraw();
    }
  }

  setTheme(isDark) {
    this._isDark = Boolean(isDark);
    this._applyThemeClass();
    if (this._map) {
      this._redraw();
    }
  }

  _applyThemeClass() {
    if (!this._canvas) return;
    this._canvas.classList.toggle("flood-zone-canvas--dark", this._isDark);
    this._canvas.classList.toggle("flood-zone-canvas--light", !this._isDark);
  }

  _animateZoom(e) {
    if (!this._canvas || !this._map) return;
    const scale = this._map.getZoomScale(e.zoom);
    const offset = this._map._getCenterOffset(e.center)._multiplyBy(-scale).subtract(this._map._getMapPanePos());
    L.DomUtil.setTransform(this._canvas, offset, scale);
  }

  _reset() {
    if (!this._map || !this._canvas) return;
    const size = this._map.getSize();
    const topLeft = this._map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(this._canvas, topLeft);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._dpr = dpr;
    this._width = size.x;
    this._height = size.y;

    this._canvas.width = Math.round(size.x * dpr);
    this._canvas.height = Math.round(size.y * dpr);
    this._canvas.style.width = `${size.x}px`;
    this._canvas.style.height = `${size.y}px`;

    this._buffer.width = this._canvas.width;
    this._buffer.height = this._canvas.height;

    this._redraw();
  }

  _metersPerPixel(latDeg, zoom) {
    return (METERS_PER_PIXEL_EQUATOR_Z0 * Math.cos((latDeg * Math.PI) / 180)) / Math.pow(2, zoom);
  }

  _drawMergedBand(points, radiusPx, blurPx, fillStyle, alpha) {
    if (!points.length) return;
    const bctx = this._bufCtx;
    const dpr = this._dpr || 1;

    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, this._buffer.width, this._buffer.height);
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    bctx.fillStyle = fillStyle;
    bctx.filter = blurPx > 0.5 ? `blur(${blurPx.toFixed(1)}px)` : "none";
    bctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const [x, y] = points[i];
      bctx.moveTo(x + radiusPx, y);
      bctx.arc(x, y, radiusPx, 0, Math.PI * 2);
    }
    bctx.fill();
    bctx.filter = "none";

    this._ctx.save();
    this._ctx.setTransform(1, 0, 0, 1, 0, 0);
    this._ctx.globalAlpha = alpha;
    this._ctx.drawImage(this._buffer, 0, 0);
    this._ctx.restore();
  }

  _redraw() {
    if (!this._map || !this._ctx) return;
    const ctx = this._ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);

    if (!this._cells.length) return;

    const zoom = this._map.getZoom();
    const centerLat = this._map.getCenter().lat;
    const mpp = this._metersPerPixel(centerLat, zoom);
    const baseMeters = RADIUS_METERS_BY_RES[this._resolution] || 28500;
    const baseRadiusPx = Math.max(4.5, baseMeters / mpp);
    const pad = baseRadiusPx * 1.6 + 24;

    const bandAll = [];
    const bandHigh = [];
    const bandSevere = [];

    for (let i = 0; i < this._cells.length; i++) {
      const cell = this._cells[i];
      const pt = this._map.latLngToContainerPoint([cell.lat, cell.lon]);
      if (pt.x < -pad || pt.x > this._width + pad || pt.y < -pad || pt.y > this._height + pad) {
        continue;
      }
      const pair = [pt.x, pt.y];
      bandAll.push(pair);
      if (cell.severity === "high" || cell.severity === "severe") {
        bandHigh.push(pair);
      }
      if (cell.severity === "severe") {
        bandSevere.push(pair);
      }
    }

    const outerBlur = Math.min(9, Math.max(1.5, baseRadiusPx * 0.14));
    const innerBlur = Math.min(6, Math.max(1.0, baseRadiusPx * 0.1));

    const outerColor = this._isDark ? "#fb7185" : "#ef6c57";
    const midColor = this._isDark ? "#f43f5e" : "#dc2626";
    const coreColor = this._isDark ? "#e11d48" : "#991b1b";

    this._drawMergedBand(bandAll, baseRadiusPx * 1.12, outerBlur, outerColor, this._isDark ? 0.3 : 0.34);
    this._drawMergedBand(bandHigh, baseRadiusPx * 0.82, innerBlur, midColor, this._isDark ? 0.28 : 0.24);
    this._drawMergedBand(bandSevere, baseRadiusPx * 0.56, innerBlur * 0.8, coreColor, this._isDark ? 0.38 : 0.34);
  }
}

/* =========================================================================
 * 4. Leaflet Map Controller
 * ========================================================================= */

const CARTO_KEY_QS = "?key=cb1_28w3_1_91e338b49cc6497d9db8b8f6";

const BASEMAPS = {
  voyager: {
    layers: [
      {
        url: `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png${CARTO_KEY_QS}`,
        options: {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
          subdomains: "abcd",
          maxZoom: 20,
        },
      },
    ],
    dark: false,
  },
  osm: {
    layers: [
      {
        url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        options: {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
          maxZoom: 19,
        },
      },
    ],
    dark: false,
  },
  topo: {
    layers: [
      {
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
        options: {
          attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom, USGS, FAO, NOAA",
          maxZoom: 19,
        },
      },
    ],
    dark: false,
  },
  satellite: {
    layers: [
      {
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        options: {
          attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics",
          maxZoom: 19,
        },
      },
      {
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
        options: {
          attribution: "",
          maxZoom: 19,
          opacity: 0.9,
        },
      },
    ],
    dark: true,
  },
  carto_light: {
    layers: [
      {
        url: `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png${CARTO_KEY_QS}`,
        options: {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
          subdomains: "abcd",
          maxZoom: 19,
        },
      },
    ],
    dark: false,
  },
  carto_dark: {
    layers: [
      {
        url: `https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png${CARTO_KEY_QS}`,
        options: {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
          subdomains: "abcd",
          maxZoom: 19,
        },
      },
    ],
    dark: true,
  },
};

const SEVERITY_COLORS = {
  severe: "#e11d48",
  high: "#f97316",
  moderate: "#f59e0b",
  advisory: "#06b6d4",
};

function metricForReturnPeriod(cell, returnPeriod) {
  if (returnPeriod === "2y") return cell.p2;
  if (returnPeriod === "5y") return cell.p5;
  if (returnPeriod === "20y") return cell.p20;
  return cell.risk_score;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

class FloodMapController {
  constructor(containerId, { onCellSelect, onZoomChange }) {
    this.onCellSelect = onCellSelect;
    this.onZoomChange = onZoomChange;
    this.selectedH3 = null;
    this.currentCells = [];
    this.currentResolution = 4;
    this.currentReturnPeriod = "composite";
    this.isDark = false;
    this.basemapId = "voyager";
    this.basemapLayers = [];

    this.map = L.map(containerId, {
      center: [-15.5, -58.5],
      zoom: 4,
      minZoom: 2,
      maxZoom: 12,
      zoomControl: false,
      preferCanvas: true,
      worldCopyJump: true,
    });

    this.map.attributionControl.setPrefix(
      '<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>',
    );

    L.control.zoom({ position: "topright" }).addTo(this.map);

    this.canvasRenderer = L.canvas({ padding: 0.4 });
    this.h3LayerGroup = L.layerGroup().addTo(this.map);
    this.floodZoneLayer = new GeographicFloodZoneLayer();
    this.wmsLayer = null;

    this.hexPolygons = new Map();
    this.showH3 = true;
    this.showZones = false;
    this.showWms = false;
    this.wmsConfig = null;
    this.activeWmsLayerId = "sumAL41EGE";

    this.map.on("zoomend", () => {
      if (this.onZoomChange) {
        this.onZoomChange(this.map.getZoom());
      }
    });
  }

  getZoom() {
    return this.map.getZoom();
  }

  setBasemapTheme(isDark) {
    this.isDark = Boolean(isDark);
    this._applyBasemap();
  }

  setBasemap(basemapId) {
    this.basemapId = basemapId || "voyager";
    this._applyBasemap();
  }

  _applyBasemap() {
    for (const layer of this.basemapLayers) {
      this.map.removeLayer(layer);
    }
    this.basemapLayers = [];

    const resolvedKey =
      this.basemapId === "voyager"
        ? this.isDark
          ? "carto_dark"
          : "voyager"
        : this.basemapId === "carto_auto"
          ? this.isDark
            ? "carto_dark"
            : "carto_light"
          : this.basemapId;
    const spec = BASEMAPS[resolvedKey] || BASEMAPS.voyager;

    for (const def of spec.layers) {
      const tileLayer = L.tileLayer(def.url, def.options).addTo(this.map);
      this.basemapLayers.push(tileLayer);
    }
    for (let i = this.basemapLayers.length - 1; i >= 0; i--) {
      this.basemapLayers[i].bringToBack();
    }

    this.floodZoneLayer.setTheme(spec.dark);
  }

  setWmsConfig(config) {
    this.wmsConfig = config;
    const defaultLayer = config.layers.find((l) => l.default) || config.layers[0];
    if (defaultLayer) {
      this.activeWmsLayerId = defaultLayer.id;
    }
  }

  setLayerVisibility({ showH3, showZones, showWms, wmsLayerId }) {
    if (typeof showH3 === "boolean") this.showH3 = showH3;
    if (typeof showZones === "boolean") this.showZones = showZones;
    if (typeof showWms === "boolean") this.showWms = showWms;
    if (wmsLayerId) this.activeWmsLayerId = wmsLayerId;

    if (this.showH3) {
      if (!this.map.hasLayer(this.h3LayerGroup)) {
        this.h3LayerGroup.addTo(this.map);
      }
    } else if (this.map.hasLayer(this.h3LayerGroup)) {
      this.map.removeLayer(this.h3LayerGroup);
    }

    this._syncFloodZoneLayer();
    this._renderWmsLayer();
  }

  highlightSelectedCell(h3Index) {
    const prev = this.selectedH3 ? this.hexPolygons.get(this.selectedH3) : null;
    if (prev) {
      prev.setStyle({ weight: 1, color: "rgba(255,255,255,0.28)" });
    }
    this.selectedH3 = h3Index;
    const next = h3Index ? this.hexPolygons.get(h3Index) : null;
    if (next) {
      next.setStyle({ weight: 2.5, color: "#ffffff" });
      next.bringToFront();
    }
  }

  renderCells(cells, { returnPeriod = "composite", resolution = 4 } = {}) {
    this.currentCells = cells;
    this.currentReturnPeriod = returnPeriod;
    this.currentResolution = resolution;
    this._renderH3Layer();
    this._syncFloodZoneLayer();
  }

  refreshLocale() {
    this._renderH3Layer();
  }

  _renderH3Layer() {
    this.h3LayerGroup.clearLayers();
    this.hexPolygons.clear();

    if (!this.currentCells.length) {
      return;
    }

    for (const cell of this.currentCells) {
      const boundary = cellToBoundary(cell.h3);
      const metric = metricForReturnPeriod(cell, this.currentReturnPeriod);
      const color = SEVERITY_COLORS[cell.severity] || SEVERITY_COLORS.advisory;
      const fillOpacity = Math.min(0.84, Math.max(0.24, 0.22 + (metric / 100) * 0.62));
      const isSelected = cell.h3 === this.selectedH3;

      const poly = L.polygon(boundary, {
        renderer: this.canvasRenderer,
        fillColor: color,
        fillOpacity,
        color: isSelected ? "#ffffff" : "rgba(255,255,255,0.28)",
        weight: isSelected ? 2.5 : 1,
      });

      const tooltipHtml = `
        <strong>${escapeHtml(translateBasin(cell.basin))}</strong><br>
        ${escapeHtml(t("tooltip.severity"))}: <strong style="color:${color}">${escapeHtml(translateSeverity(cell.severity).toUpperCase())}</strong><br>
        ${escapeHtml(t("rp.2y"))}: <strong>${cell.p2}%</strong> · ${escapeHtml(t("rp.5y"))}: <strong>${cell.p5}%</strong> · ${escapeHtml(t("rp.20y"))}: <strong>${cell.p20}%</strong><br>
        ${escapeHtml(t("tooltip.medianFlow"))}: <strong>${formatNumber(cell.discharge_median)} m³/s</strong>
      `;
      poly.bindTooltip(tooltipHtml, {
        className: "flood-tooltip",
        sticky: true,
        direction: "top",
        offset: [0, -8],
      });

      poly.on("click", () => {
        this.highlightSelectedCell(cell.h3);
        if (this.onCellSelect) {
          this.onCellSelect(cell);
        }
      });

      poly.addTo(this.h3LayerGroup);
      this.hexPolygons.set(cell.h3, poly);
    }
  }

  _syncFloodZoneLayer() {
    if (this.showZones) {
      if (!this.map.hasLayer(this.floodZoneLayer)) {
        this.floodZoneLayer.addTo(this.map);
      }
      this.floodZoneLayer.setData(this.currentCells, {
        resolution: this.currentResolution,
        returnPeriod: this.currentReturnPeriod,
      });
      this.floodZoneLayer.setTheme(this.isDark);
    } else if (this.map.hasLayer(this.floodZoneLayer)) {
      this.map.removeLayer(this.floodZoneLayer);
    }
  }

  _renderWmsLayer() {
    if (this.wmsLayer) {
      this.map.removeLayer(this.wmsLayer);
      this.wmsLayer = null;
    }
    if (!this.showWms || !this.wmsConfig) {
      return;
    }

    this.wmsLayer = L.tileLayer.wms(this.wmsConfig.base_url, {
      layers: this.activeWmsLayerId,
      format: "image/png",
      transparent: true,
      version: this.wmsConfig.version || "1.3.0",
      opacity: 0.72,
      attribution: this.wmsConfig.attribution,
    }).addTo(this.map);
  }
}

/* =========================================================================
 * 5. Forecast Timeline Controller
 * ========================================================================= */

const WINDOW_RANGES = {
  "1-3d": [1, 3],
  "4-10d": [4, 10],
  "11-15d": [11, 15],
  "11-30d": [11, 30],
};

function syncSliderProgress(slider) {
  slider.style.setProperty("--attr-min", slider.min || "0");
  slider.style.setProperty("--attr-max", slider.max || "100");
  slider.style.setProperty("--control-value", slider.value);
}

class TimelineController {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.summaries = [];
    this.mode = "day";
    this.currentDay = 1;
    this.currentWindow = null;
    this.playTimer = null;
    this.maxDay = 15;

    this.daySlider = document.getElementById("day-slider");
    this.minDayLabel = document.getElementById("min-day-label");
    this.maxDayLabel = document.getElementById("max-day-label");
    this.horizonLabel = document.getElementById("selected-horizon-label");
    this.validDateLabel = document.getElementById("selected-valid-date");
    this.playBtn = document.getElementById("play-toggle");
    this.playIcon = document.getElementById("play-icon");
    this.presetBtns = Array.from(document.querySelectorAll(".preset-btn"));

    this._bindEvents();
  }

  init(metadata) {
    this.summaries = metadata.daily_summaries || [];
    this.maxDay = metadata.lead_days.length ? metadata.lead_days[metadata.lead_days.length - 1] : 15;
    this.daySlider.min = "1";
    this.daySlider.max = String(this.maxDay);
    this.daySlider.value = "1";
    syncSliderProgress(this.daySlider);

    this.refreshLocale();
  }

  refreshLocale() {
    if (this.minDayLabel) this.minDayLabel.textContent = t("timeline.dayBound", { day: 1 });
    if (this.maxDayLabel) this.maxDayLabel.textContent = t("timeline.dayBound", { day: this.maxDay });
    this.playBtn.setAttribute("aria-label", this.playTimer ? t("aria.pause") : t("aria.play"));
    this._updateLabels();
  }

  _bindEvents() {
    this.daySlider.addEventListener("input", () => {
      this.stopPlayback();
      this.mode = "day";
      this.currentWindow = null;
      this.currentDay = Number(this.daySlider.value);
      syncSliderProgress(this.daySlider);
      this._syncPresets();
      this._updateLabels();
      this._emit();
    });

    this.playBtn.addEventListener("click", () => {
      if (this.playTimer) {
        this.stopPlayback();
      } else {
        this.startPlayback();
      }
    });

    for (const btn of this.presetBtns) {
      btn.addEventListener("click", () => {
        this.stopPlayback();
        const mode = btn.dataset.mode;
        const val = btn.dataset.value;
        if (mode === "day") {
          this.mode = "day";
          this.currentWindow = null;
          this.currentDay = Number(val);
          this.daySlider.value = String(this.currentDay);
          syncSliderProgress(this.daySlider);
        } else {
          this.mode = "window";
          this.currentWindow = val;
        }
        this._syncPresets();
        this._updateLabels();
        this._emit();
      });
    }
  }

  startPlayback() {
    if (!this.summaries.length) return;
    this.mode = "day";
    this.currentWindow = null;
    this._syncPresets();
    this.playBtn.setAttribute("aria-pressed", "true");
    this.playBtn.setAttribute("aria-label", t("aria.pause"));
    this.playIcon.textContent = "❚❚";

    const maxDay = Number(this.daySlider.max);
    this.playTimer = window.setInterval(() => {
      this.currentDay = this.currentDay >= maxDay ? 1 : this.currentDay + 1;
      this.daySlider.value = String(this.currentDay);
      syncSliderProgress(this.daySlider);
      this._updateLabels();
      this._emit();
    }, 1100);
  }

  stopPlayback() {
    if (this.playTimer) {
      window.clearInterval(this.playTimer);
      this.playTimer = null;
    }
    this.playBtn.setAttribute("aria-pressed", "false");
    this.playBtn.setAttribute("aria-label", t("aria.play"));
    this.playIcon.textContent = "▶";
  }

  _syncPresets() {
    for (const btn of this.presetBtns) {
      const match =
        (this.mode === "day" && btn.dataset.mode === "day" && Number(btn.dataset.value) === this.currentDay) ||
        (this.mode === "window" && btn.dataset.mode === "window" && btn.dataset.value === this.currentWindow);
      btn.classList.toggle("is-active", match);
    }
  }

  _updateLabels() {
    if (this.mode === "window") {
      const winKey = `timeline.win.${this.currentWindow}`;
      this.horizonLabel.textContent = t(winKey) !== winKey ? t(winKey) : this.currentWindow;

      const bounds = WINDOW_RANGES[this.currentWindow];
      const inRange = bounds
        ? this.summaries.filter((s) => s.day >= bounds[0] && s.day <= bounds[1])
        : [];
      if (inRange.length) {
        const rangeLabel = formatDateRange(inRange[0].valid_date, inRange[inRange.length - 1].valid_date);
        this.validDateLabel.textContent = t("timeline.peakRisk", { range: rangeLabel });
      } else {
        this.validDateLabel.textContent = t("timeline.peakRiskFallback");
      }
      this.daySlider.setAttribute("aria-valuetext", `${this.horizonLabel.textContent}, ${this.validDateLabel.textContent}`);
      return;
    }

    const summary = this.summaries.find((s) => s.day === this.currentDay);
    const label =
      this.currentDay === 1
        ? t("timeline.day1")
        : t("timeline.dayN", { day: this.currentDay, hours: this.currentDay * 24 });
    const formattedDate = summary ? formatCalendarDate(summary.valid_date) : "";
    this.horizonLabel.textContent = label;
    this.validDateLabel.textContent = formattedDate;
    this.daySlider.setAttribute("aria-valuetext", `${label}${formattedDate ? `, ${formattedDate}` : ""}`);
  }

  _emit() {
    if (this.onChange) {
      this.onChange({
        mode: this.mode,
        day: this.mode === "day" ? this.currentDay : null,
        window: this.mode === "window" ? this.currentWindow : null,
      });
    }
  }
}

/* =========================================================================
 * 6. H3 Cell Detail Drawer & SVG Trajectory Chart
 * ========================================================================= */

function fmtFlow(value) {
  if (value == null || Number.isNaN(value)) return "—";
  return `${formatNumber(value)} m³/s`;
}

function buildLinePath(series, key, width, height, pad) {
  if (!series.length) return "";
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  return series
    .map((pt, idx) => {
      const x = pad.left + (series.length === 1 ? plotW / 2 : (idx / (series.length - 1)) * plotW);
      const y = pad.top + plotH - (Math.min(100, Math.max(0, pt[key])) / 100) * plotH;
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

class CellDrawerController {
  constructor({ onClose }) {
    this.onClose = onClose;
    this.currentCell = null;
    this.currentSeries = null;
    this.currentSelectedDay = null;
    this.currentMaxDay = 15;

    this.drawer = document.getElementById("cell-drawer");
    this.closeBtn = document.getElementById("drawer-close");

    this.severityEl = document.getElementById("drawer-severity");
    this.basinEl = document.getElementById("drawer-basin");
    this.h3El = document.getElementById("drawer-h3");
    this.coordsEl = document.getElementById("drawer-coords");
    this.dischargeEl = document.getElementById("drawer-discharge");
    this.dischargeMaxEl = document.getElementById("drawer-discharge-max");

    this.barP2 = document.getElementById("bar-p2");
    this.barP5 = document.getElementById("bar-p5");
    this.barP20 = document.getElementById("bar-p20");
    this.valP2 = document.getElementById("val-p2");
    this.valP5 = document.getElementById("val-p5");
    this.valP20 = document.getElementById("val-p20");
    this.th2y = document.getElementById("th-2y");
    this.th5y = document.getElementById("th-5y");
    this.th20y = document.getElementById("th-20y");
    this.chartEl = document.getElementById("cell-chart");
    this.chartTitleEl = document.getElementById("drawer-chart-title");

    this.closeBtn.addEventListener("click", () => this.close());
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.drawer.hidden) {
        this.close();
      }
    });
  }

  async open(cell, resolution, selectedDay) {
    this.currentCell = cell;
    this.currentSelectedDay = selectedDay;
    this.currentSeries = null;
    this.drawer.hidden = false;

    this._renderCellMeta(cell);
    this.chartEl.innerHTML = `<div style="display:grid;place-items:center;height:100%;font-size:0.75rem;opacity:0.7;">${escapeHtml(t("drawer.loadingTrajectory"))}</div>`;

    try {
      const ts = await getCellTimeSeries(cell.h3, resolution);
      this.currentSeries = ts.series || [];
      this._renderChart(this.currentSeries, selectedDay);
    } catch (err) {
      this.chartEl.innerHTML = `<div style="display:grid;place-items:center;height:100%;font-size:0.75rem;">${escapeHtml(err.message)}</div>`;
    }
  }

  refreshLocale() {
    if (this.chartTitleEl) {
      this.chartTitleEl.textContent = t("drawer.trajectoryTitle", { maxDay: this.currentMaxDay });
    }
    if (!this.drawer.hidden && this.currentCell) {
      this._renderCellMeta(this.currentCell);
      if (this.currentSeries) {
        this._renderChart(this.currentSeries, this.currentSelectedDay);
      }
    }
  }

  _renderCellMeta(cell) {
    this.severityEl.textContent = translateSeverity(cell.severity);
    this.severityEl.className = `severity-badge severity-badge--${cell.severity}`;
    this.basinEl.textContent = translateBasin(cell.basin);
    this.h3El.textContent = cell.h3;
    this.coordsEl.textContent = `${cell.lat.toFixed(2)}°, ${cell.lon.toFixed(2)}°`;
    this.dischargeEl.textContent = fmtFlow(cell.discharge_median);
    this.dischargeMaxEl.textContent = fmtFlow(cell.discharge_max);

    this.barP2.style.inlineSize = `${cell.p2}%`;
    this.barP5.style.inlineSize = `${cell.p5}%`;
    this.barP20.style.inlineSize = `${cell.p20}%`;
    this.valP2.textContent = `${cell.p2}%`;
    this.valP5.textContent = `${cell.p5}%`;
    this.valP20.textContent = `${cell.p20}%`;

    this.th2y.textContent = cell.threshold_2y ? `(${formatNumber(cell.threshold_2y)} m³/s)` : "";
    this.th5y.textContent = cell.threshold_5y ? `(${formatNumber(cell.threshold_5y)} m³/s)` : "";
    this.th20y.textContent = cell.threshold_20y ? `(${formatNumber(cell.threshold_20y)} m³/s)` : "";
  }

  close() {
    this.drawer.hidden = true;
    this.currentCell = null;
    this.currentSeries = null;
    if (this.onClose) this.onClose();
  }

  _renderChart(series, selectedDay) {
    if (!series.length) {
      this.chartEl.innerHTML = "";
      return;
    }

    const maxDay = series[series.length - 1].day;
    this.currentMaxDay = maxDay;
    if (this.chartTitleEl) {
      this.chartTitleEl.textContent = t("drawer.trajectoryTitle", { maxDay });
    }

    const width = 310;
    const height = 132;
    const pad = { top: 10, right: 10, bottom: 22, left: 28 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const p2Path = buildLinePath(series, "p2", width, height, pad);
    const p5Path = buildLinePath(series, "p5", width, height, pad);
    const p20Path = buildLinePath(series, "p20", width, height, pad);

    let dayMarker = "";
    if (selectedDay) {
      const idx = series.findIndex((s) => s.day === selectedDay);
      if (idx >= 0) {
        const x = pad.left + (series.length === 1 ? plotW / 2 : (idx / (series.length - 1)) * plotW);
        dayMarker = `<line x1="${x.toFixed(1)}" y1="${pad.top}" x2="${x.toFixed(1)}" y2="${pad.top + plotH}" stroke="currentColor" stroke-opacity="0.35" stroke-dasharray="3,3" />`;
      }
    }

    const yTicks = [0, 50, 100]
      .map((v) => {
        const y = pad.top + plotH - (v / 100) * plotH;
        return `
          <line x1="${pad.left}" y1="${y}" x2="${pad.left + plotW}" y2="${y}" stroke="currentColor" stroke-opacity="0.12" />
          <text x="${pad.left - 4}" y="${y + 3}" text-anchor="end" font-size="9" fill="currentColor" opacity="0.65">${v}%</text>
        `;
      })
      .join("");

    const xTicks = [1, Math.ceil(maxDay / 2), maxDay]
      .map((d) => {
        const idx = series.findIndex((s) => s.day === d);
        if (idx < 0) return "";
        const x = pad.left + (series.length === 1 ? plotW / 2 : (idx / (series.length - 1)) * plotW);
        const label = series[idx].valid_date ? formatShortDate(series[idx].valid_date) : `D${d}`;
        const anchor = d === 1 ? "start" : d === maxDay ? "end" : "middle";
        return `<text x="${x.toFixed(1)}" y="${height - 5}" text-anchor="${anchor}" font-size="9" fill="currentColor" opacity="0.65">${escapeHtml(label)}</text>`;
      })
      .join("");

    this.chartEl.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" aria-hidden="true">
        ${yTicks}
        ${xTicks}
        ${dayMarker}
        <path d="${p2Path}" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${p5Path}" fill="none" stroke="#f97316" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${p20Path}" fill="none" stroke="#e11d48" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    `;
  }
}

/* =========================================================================
 * 7. Application Bootstrap & UI Controls
 * ========================================================================= */

const state = {
  metadata: null,
  wmsConfig: null,
  day: 1,
  window: null,
  returnPeriod: "composite",
  resolutionMode: "auto",
  activeResolution: 4,
  minProb: 10,
  showH3: true,
  showZones: false,
  showWms: false,
  wmsLayerId: "sumAL41EGE",
};

const els = {
  runDateText: document.getElementById("run-date-text"),
  runBadgeDot: document.querySelector("#run-badge .status-dot"),
  langSelect: document.getElementById("lang-select"),
  langLabel: document.getElementById("lang-label"),
  infoOpen: document.getElementById("info-open"),
  infoDialog: document.getElementById("info-dialog"),
  themeToggle: document.getElementById("theme-toggle"),
  controlsPanel: document.querySelector(".controls-panel"),
  toggleControls: document.getElementById("toggle-controls"),
  controlsBody: document.getElementById("controls-body"),
  layerH3: document.getElementById("layer-h3"),
  layerHeat: document.getElementById("layer-heat"),
  layerWms: document.getElementById("layer-wms"),
  wmsLayerRow: document.getElementById("wms-layer-row"),
  wmsLayerSelect: document.getElementById("wms-layer-select"),
  minProbSlider: document.getElementById("min-prob-slider"),
  minProbValue: document.getElementById("min-prob-value"),
  h3ResSelect: document.getElementById("h3-res-select"),
  basemapSelect: document.getElementById("basemap-select"),
  statusToast: document.getElementById("status-toast"),
};

function isDarkSchemeActive() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const metaContent = meta ? meta.content : "";
  if (metaContent === "dark") return true;
  if (metaContent === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function syncThemeAttributes(scheme) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (scheme === "light" || scheme === "dark") {
    if (meta) meta.content = scheme;
    document.documentElement.setAttribute("data-theme", scheme);
  } else {
    if (meta) meta.content = "light dark";
    document.documentElement.removeAttribute("data-theme");
  }
}

function showToast(message, autoHideMs = 0) {
  els.statusToast.textContent = message;
  els.statusToast.hidden = false;
  if (autoHideMs > 0) {
    window.setTimeout(() => {
      if (els.statusToast.textContent === message) {
        els.statusToast.hidden = true;
      }
    }, autoHideMs);
  }
}

function hideToast() {
  els.statusToast.hidden = true;
}

function setupThemeToggle(mapCtrl) {
  const sysDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  const applyBasemap = () => {
    mapCtrl.setBasemapTheme(isDarkSchemeActive());
  };

  els.themeToggle.addEventListener("click", () => {
    const currentlyDark = isDarkSchemeActive();
    const target = currentlyDark ? "light" : "dark";
    const systemScheme = sysDarkQuery.matches ? "dark" : "light";

    try {
      if (target === systemScheme) {
        localStorage.removeItem("color-scheme");
        syncThemeAttributes(null);
      } else {
        localStorage.setItem("color-scheme", target);
        syncThemeAttributes(target);
      }
    } catch (_) {
      syncThemeAttributes(target);
    }
    applyBasemap();
  });

  window.addEventListener("storage", (e) => {
    if (e.key === "color-scheme") {
      syncThemeAttributes(e.newValue === "light" || e.newValue === "dark" ? e.newValue : null);
      applyBasemap();
    }
  });

  if (typeof sysDarkQuery.addEventListener === "function") {
    sysDarkQuery.addEventListener("change", applyBasemap);
  } else if (typeof sysDarkQuery.addListener === "function") {
    sysDarkQuery.addListener(applyBasemap);
  }
  applyBasemap();
}

function setupInfoDialog() {
  const { infoOpen, infoDialog } = els;
  if (!infoOpen || !infoDialog) return;

  const hasNativeDialog =
    typeof HTMLDialogElement !== "undefined" && typeof infoDialog.showModal === "function";

  if (hasNativeDialog) {
    infoOpen.addEventListener("click", () => {
      if (!infoDialog.open) {
        infoDialog.showModal();
      }
    });

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const isOutside = (e) => {
        const r = infoDialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      infoDialog.addEventListener("pointerdown", (e) => {
        pressedOutside = isOutside(e);
      });
      infoDialog.addEventListener("pointerup", (e) => {
        if (pressedOutside && isOutside(e)) {
          infoDialog.close();
        }
        pressedOutside = false;
      });
    }
    return;
  }

  const backdrop = document.createElement("div");
  backdrop.className = "dialog-backdrop-fallback";
  backdrop.hidden = true;
  document.body.appendChild(backdrop);

  const openFallback = () => {
    infoDialog.setAttribute("open", "");
    infoDialog.classList.add("is-fallback-open");
    backdrop.hidden = false;
    const closeBtn = infoDialog.querySelector("button");
    if (closeBtn) closeBtn.focus();
  };

  const closeFallback = () => {
    infoDialog.removeAttribute("open");
    infoDialog.classList.remove("is-fallback-open");
    backdrop.hidden = true;
    infoOpen.focus();
  };

  infoOpen.addEventListener("click", openFallback);
  backdrop.addEventListener("click", closeFallback);
  const closeForm = infoDialog.querySelector('form[method="dialog"]');
  if (closeForm) {
    closeForm.addEventListener("submit", (e) => {
      e.preventDefault();
      closeFallback();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && infoDialog.classList.contains("is-fallback-open")) {
      closeFallback();
    }
  });
}

function syncCheckedClasses() {
  for (const label of document.querySelectorAll(".toggle-chip, .segmented label")) {
    const input = label.querySelector("input");
    if (input) {
      label.classList.toggle("is-checked", Boolean(input.checked));
    }
  }
}

function renderWmsOptions() {
  if (!state.wmsConfig) return;
  const previous = state.wmsLayerId;
  els.wmsLayerSelect.innerHTML = "";
  for (const layer of state.wmsConfig.layers) {
    const opt = document.createElement("option");
    opt.value = layer.id;
    const i18nKey = `wms.${layer.id}`;
    opt.textContent = t(i18nKey) !== i18nKey ? t(i18nKey) : layer.title;
    if (layer.id === previous || (!previous && layer.default)) {
      opt.selected = true;
      state.wmsLayerId = layer.id;
    }
    els.wmsLayerSelect.appendChild(opt);
  }
}

function renderResolutionOptions(resolveEffectiveResolution, mapCtrl) {
  if (!state.metadata) return;
  const avail = state.metadata.available_resolutions || [4];
  els.h3ResSelect.innerHTML = "";
  if (avail.length > 1) {
    const autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = t("controls.resAuto");
    if (state.resolutionMode === "auto") autoOpt.selected = true;
    els.h3ResSelect.appendChild(autoOpt);
  }
  for (const res of avail) {
    const opt = document.createElement("option");
    opt.value = String(res);
    const resKey = `controls.res${res}`;
    opt.textContent = t(resKey) !== resKey ? t(resKey) : `Res ${res}`;
    if (state.resolutionMode === String(res)) opt.selected = true;
    els.h3ResSelect.appendChild(opt);
  }
  state.activeResolution = resolveEffectiveResolution(mapCtrl.getZoom());
}

function applyStaticTranslations() {
  document.documentElement.lang = HTML_LANG[currentLang] || "en";
  document.title = t("page.title");
  if (els.langLabel) {
    els.langLabel.textContent = currentLang.toUpperCase();
  }

  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll("[data-i18n-html]")) {
    el.innerHTML = t(el.dataset.i18nHtml);
  }
  for (const el of document.querySelectorAll("[data-i18n-aria]")) {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  }

  const expanded = els.toggleControls.getAttribute("aria-expanded") === "true";
  els.toggleControls.setAttribute(
    "aria-label",
    expanded ? t("aria.collapseControls") : t("aria.expandControls"),
  );
  els.minProbSlider.setAttribute("aria-valuetext", t("controls.minProbText", { value: state.minProb }));

  if (state.metadata) {
    els.runDateText.textContent = t("status.dataFrom", {
      date: formatForecastRunUtc(state.metadata.forecast_date),
    });
  }
}

async function bootstrap() {
  const drawerCtrl = new CellDrawerController({
    onClose: () => mapCtrl.highlightSelectedCell(null),
  });

  const resolveEffectiveResolution = (zoom) => {
    const avail = (state.metadata && state.metadata.available_resolutions) || [4];
    if (state.resolutionMode !== "auto") {
      return Number(state.resolutionMode);
    }
    if (zoom >= 6 && avail.includes(5)) return 5;
    return avail.includes(4) ? 4 : avail[0];
  };

  const mapCtrl = new FloodMapController("map", {
    onCellSelect: (cell) => {
      drawerCtrl.open(cell, state.activeResolution, state.day);
    },
    onZoomChange: (zoom) => {
      if (state.resolutionMode !== "auto" || !state.metadata) return;
      const nextRes = resolveEffectiveResolution(zoom);
      if (nextRes !== state.activeResolution) {
        state.activeResolution = nextRes;
        refreshRiskLayer();
      }
    },
  });

  try {
    const savedBasemap = localStorage.getItem("basemap");
    if (savedBasemap && els.basemapSelect.querySelector(`option[value="${savedBasemap}"]`)) {
      els.basemapSelect.value = savedBasemap;
    }
  } catch (_) {}
  mapCtrl.setBasemap(els.basemapSelect.value);

  setupThemeToggle(mapCtrl);
  setupInfoDialog();

  const timelineCtrl = new TimelineController({
    onChange: ({ day, window: win }) => {
      state.day = day;
      state.window = win;
      refreshRiskLayer();
    },
  });

  const setLanguage = (lang, persist = true) => {
    if (!TRANSLATIONS[lang]) return;
    currentLang = lang;
    if (els.langSelect) els.langSelect.value = lang;
    if (persist) {
      try {
        localStorage.setItem("lang", lang);
      } catch (_) {}
    }
    rebuildDateFormatters();
    applyStaticTranslations();
    renderWmsOptions();
    renderResolutionOptions(resolveEffectiveResolution, mapCtrl);
    timelineCtrl.refreshLocale();
    drawerCtrl.refreshLocale();
    mapCtrl.refreshLocale();
  };

  if (els.langSelect) {
    els.langSelect.value = currentLang;
    els.langSelect.addEventListener("change", () => {
      setLanguage(els.langSelect.value, true);
    });
  }

  window.addEventListener("storage", (e) => {
    if (e.key === "lang" && e.newValue && TRANSLATIONS[e.newValue]) {
      setLanguage(e.newValue, false);
    }
  });

  async function refreshRiskLayer() {
    try {
      const data = await getForecastRisk({
        day: state.day,
        window: state.window,
        returnPeriod: state.returnPeriod,
        resolution: state.activeResolution,
        minProb: state.minProb,
      });
      mapCtrl.renderCells(data.cells, {
        returnPeriod: state.returnPeriod,
        resolution: state.activeResolution,
      });
      hideToast();
    } catch (err) {
      showToast(t("toast.riskError", { error: err.message }));
    }
  }

  const setControlsExpanded = (expanded) => {
    els.toggleControls.setAttribute("aria-expanded", String(expanded));
    els.toggleControls.setAttribute(
      "aria-label",
      expanded ? t("aria.collapseControls") : t("aria.expandControls"),
    );
    els.controlsBody.hidden = !expanded;
    if (els.controlsPanel) {
      els.controlsPanel.classList.toggle("is-collapsed", !expanded);
    }
  };

  setControlsExpanded(!window.matchMedia("(max-width: 760px)").matches);
  syncCheckedClasses();
  applyStaticTranslations();
  timelineCtrl.refreshLocale();

  els.toggleControls.addEventListener("click", () => {
    const expanded = els.toggleControls.getAttribute("aria-expanded") === "true";
    setControlsExpanded(!expanded);
  });

  els.layerH3.addEventListener("change", () => {
    state.showH3 = els.layerH3.checked;
    syncCheckedClasses();
    mapCtrl.setLayerVisibility({ showH3: state.showH3 });
  });

  els.layerHeat.addEventListener("change", () => {
    state.showZones = els.layerHeat.checked;
    syncCheckedClasses();
    mapCtrl.setLayerVisibility({ showZones: state.showZones });
  });

  els.layerWms.addEventListener("change", () => {
    state.showWms = els.layerWms.checked;
    els.wmsLayerRow.hidden = !state.showWms;
    syncCheckedClasses();
    mapCtrl.setLayerVisibility({ showWms: state.showWms, wmsLayerId: state.wmsLayerId });
  });

  els.wmsLayerSelect.addEventListener("change", () => {
    state.wmsLayerId = els.wmsLayerSelect.value;
    mapCtrl.setLayerVisibility({ showWms: state.showWms, wmsLayerId: state.wmsLayerId });
  });

  for (const radio of document.querySelectorAll('input[name="return-period"]')) {
    radio.addEventListener("change", () => {
      if (radio.checked) {
        state.returnPeriod = radio.value;
        syncCheckedClasses();
        refreshRiskLayer();
      }
    });
  }

  syncSliderProgress(els.minProbSlider);
  els.minProbSlider.addEventListener("input", () => {
    state.minProb = Number(els.minProbSlider.value);
    els.minProbValue.textContent = `${state.minProb}%`;
    els.minProbSlider.setAttribute("aria-valuetext", t("controls.minProbText", { value: state.minProb }));
    syncSliderProgress(els.minProbSlider);
    refreshRiskLayer();
  });

  els.h3ResSelect.addEventListener("change", () => {
    state.resolutionMode = els.h3ResSelect.value;
    state.activeResolution = resolveEffectiveResolution(mapCtrl.getZoom());
    drawerCtrl.close();
    refreshRiskLayer();
  });

  els.basemapSelect.addEventListener("change", () => {
    const basemapId = els.basemapSelect.value;
    mapCtrl.setBasemap(basemapId);
    try {
      localStorage.setItem("basemap", basemapId);
    } catch (_) {}
  });

  showToast(t("toast.loadingMeta"));

  try {
    const [metadata, wmsConfig] = await Promise.all([getForecastMetadata(), getWmsConfig()]);
    state.metadata = metadata;
    state.wmsConfig = wmsConfig;

    mapCtrl.setWmsConfig(wmsConfig);
    renderWmsOptions();

    if ((metadata.available_resolutions || []).length > 1) {
      state.resolutionMode = "auto";
    } else {
      state.resolutionMode = String(metadata.default_resolution || 4);
    }
    renderResolutionOptions(resolveEffectiveResolution, mapCtrl);

    els.runDateText.textContent = t("status.dataFrom", {
      date: formatForecastRunUtc(metadata.forecast_date),
    });
    timelineCtrl.init(metadata);
    await refreshRiskLayer();
  } catch (err) {
    els.runDateText.textContent = t("status.awaiting");
    els.runBadgeDot.classList.add("status-dot--warn");
    showToast(t("toast.metaError", { error: err.message }));
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
