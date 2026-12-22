/**
 * Main Vanilla JS coordinator for Flood Forecasting South America (GloFAS v5.0).
 */

import { getForecastMetadata, getForecastRisk, getWmsConfig } from "./api.js";
import { formatForecastRunUtc } from "./dates.js";
import { CellDrawerController } from "./drawer.js";
import { FloodMapController } from "./map.js";
import { TimelineController, syncSliderProgress } from "./timeline.js";

const state = {
  metadata: null,
  day: 1,
  window: null,
  returnPeriod: "composite",
  resolutionMode: "auto", // "auto" | "4" | "5"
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

    // Two-state override model: revert to system if target matches OS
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

    // Light-dismiss fallback for browsers without native <dialog closedby="any"> (e.g., Safari)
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

  // Fallback modal behavior for older browsers without <dialog>.showModal() (Safari < 15.4, Firefox < 98)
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

  // Restore persisted basemap preference (default: CARTO Voyager with cities & roads)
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
      showToast(`Could not load forecast risk: ${err.message}`);
    }
  }

  // Controls event listeners (collapsed by default on mobile viewports)
  const setControlsExpanded = (expanded) => {
    els.toggleControls.setAttribute("aria-expanded", String(expanded));
    els.toggleControls.setAttribute("aria-label", expanded ? "Collapse controls" : "Expand controls");
    els.controlsBody.hidden = !expanded;
    if (els.controlsPanel) {
      els.controlsPanel.classList.toggle("is-collapsed", !expanded);
    }
    els.toggleControls.firstElementChild.textContent = expanded ? "−" : "+";
  };

  setControlsExpanded(!window.matchMedia("(max-width: 760px)").matches);
  syncCheckedClasses();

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
    els.minProbSlider.setAttribute("aria-valuetext", `${state.minProb} percent`);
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

  // Load WMS config & GloFAS v5.0 forecast metadata
  showToast("Loading live GloFAS v5.0 forecast metadata…");

  try {
    const [metadata, wmsConfig] = await Promise.all([getForecastMetadata(), getWmsConfig()]);
    state.metadata = metadata;

    // Populate WMS selector
    mapCtrl.setWmsConfig(wmsConfig);
    els.wmsLayerSelect.innerHTML = "";
    for (const layer of wmsConfig.layers) {
      const opt = document.createElement("option");
      opt.value = layer.id;
      opt.textContent = layer.title;
      if (layer.default) {
        opt.selected = true;
        state.wmsLayerId = layer.id;
      }
      els.wmsLayerSelect.appendChild(opt);
    }

    // Populate H3 resolutions available (default to Auto: Res 4 continental -> Res 5 zoomed in)
    els.h3ResSelect.innerHTML = "";
    if (metadata.available_resolutions.length > 1) {
      const autoOpt = document.createElement("option");
      autoOpt.value = "auto";
      autoOpt.textContent = "Auto (Zoom)";
      autoOpt.selected = true;
      els.h3ResSelect.appendChild(autoOpt);
      state.resolutionMode = "auto";
      state.activeResolution = resolveEffectiveResolution(mapCtrl.getZoom());
    } else {
      state.resolutionMode = String(metadata.default_resolution);
      state.activeResolution = metadata.default_resolution;
    }
    const resLabels = { 4: "Res 4 (~22 km)", 5: "Res 5 (~8.5 km)" };
    for (const res of metadata.available_resolutions) {
      const opt = document.createElement("option");
      opt.value = String(res);
      opt.textContent = resLabels[res] || `Res ${res}`;
      if (state.resolutionMode !== "auto" && res === metadata.default_resolution) {
        opt.selected = true;
      }
      els.h3ResSelect.appendChild(opt);
    }

    els.runDateText.textContent = `Data from ${formatForecastRunUtc(metadata.forecast_date)}`;
    timelineCtrl.init(metadata);
    await refreshRiskLayer();
  } catch (err) {
    els.runDateText.textContent = "Awaiting forecast snapshot";
    els.runBadgeDot.classList.add("status-dot--warn");
    showToast(`Forecast data unavailable: ${err.message}`);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
