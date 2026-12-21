/**
 * Leaflet map controller for South America Flood Forecasting:
 * - Default: Sparse Canvas-rendered H3 Hex Tiles ONLY over forecasted flood-risk zones
 * - Optional: Geographic-scale Flood Zones (continuous merged risk wash scaling with zoom)
 * - Optional: Official Copernicus CEMS GloFAS OGC WMS-T overlay
 */

import { GeographicFloodZoneLayer } from "./floodZoneLayer.js";

const BASEMAPS = {
  dark: {
    url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_28w3_1_91e338b49cc6497d9db8b8f6",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
  },
  light: {
    url: "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=cb1_28w3_1_91e338b49cc6497d9db8b8f6",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
  },
};

export const SEVERITY_COLORS = {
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
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class FloodMapController {
  constructor(containerId, { onCellSelect, onZoomChange }) {
    this.onCellSelect = onCellSelect;
    this.onZoomChange = onZoomChange;
    this.selectedH3 = null;
    this.currentCells = [];
    this.currentResolution = 4;
    this.currentReturnPeriod = "composite";
    this.isDark = false;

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

    this.basemapLayer = null;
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
    const spec = this.isDark ? BASEMAPS.dark : BASEMAPS.light;
    if (this.basemapLayer) {
      this.map.removeLayer(this.basemapLayer);
    }
    this.basemapLayer = L.tileLayer(spec.url, {
      attribution: spec.attribution,
      subdomains: "abcd",
      maxZoom: 19,
    }).addTo(this.map);
    this.basemapLayer.bringToBack();
    this.floodZoneLayer.setTheme(this.isDark);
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

  flyToBasin(lat, lon, zoom) {
    this.map.flyTo([lat, lon], zoom, { duration: 0.75 });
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

  _renderH3Layer() {
    this.h3LayerGroup.clearLayers();
    this.hexPolygons.clear();

    if (!window.h3 || !this.currentCells.length) {
      return;
    }

    for (const cell of this.currentCells) {
      const boundary = window.h3.cellToBoundary(cell.h3);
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
        <strong>${escapeHtml(cell.basin)}</strong><br>
        Severity: <strong style="color:${color}">${escapeHtml(cell.severity.toUpperCase())}</strong><br>
        2-yr: <strong>${cell.p2}%</strong> · 5-yr: <strong>${cell.p5}%</strong> · 20-yr: <strong>${cell.p20}%</strong><br>
        Median flow: <strong>${Math.round(cell.discharge_median).toLocaleString()} m³/s</strong>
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
