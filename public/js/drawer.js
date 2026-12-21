/**
 * Right slide-over H3 cell detail inspector with SVG multi-day probability trajectory chart.
 */

import { getCellTimeSeries } from "./api.js";
import { formatShortDate } from "./dates.js";

function fmtFlow(value) {
  if (value == null || Number.isNaN(value)) return "—";
  return `${Math.round(value).toLocaleString()} m³/s`;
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

export class CellDrawerController {
  constructor({ onClose }) {
    this.onClose = onClose;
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
    this.chartMaxDayEl = document.getElementById("chart-max-day");

    this.closeBtn.addEventListener("click", () => this.close());
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.drawer.hidden) {
        this.close();
      }
    });
  }

  async open(cell, resolution, selectedDay) {
    this.drawer.hidden = false;

    this.severityEl.textContent = cell.severity;
    this.severityEl.className = `severity-badge severity-badge--${cell.severity}`;
    this.basinEl.textContent = cell.basin;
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

    this.th2y.textContent = cell.threshold_2y ? `(${Math.round(cell.threshold_2y).toLocaleString()} m³/s)` : "";
    this.th5y.textContent = cell.threshold_5y ? `(${Math.round(cell.threshold_5y).toLocaleString()} m³/s)` : "";
    this.th20y.textContent = cell.threshold_20y ? `(${Math.round(cell.threshold_20y).toLocaleString()} m³/s)` : "";

    this.chartEl.innerHTML = '<div style="display:grid;place-items:center;height:100%;font-size:0.75rem;opacity:0.7;">Loading trajectory…</div>';

    try {
      const ts = await getCellTimeSeries(cell.h3, resolution);
      this._renderChart(ts.series || [], selectedDay);
    } catch (err) {
      this.chartEl.innerHTML = `<div style="display:grid;place-items:center;height:100%;font-size:0.75rem;">${err.message}</div>`;
    }
  }

  close() {
    this.drawer.hidden = true;
    if (this.onClose) this.onClose();
  }

  _renderChart(series, selectedDay) {
    if (!series.length) {
      this.chartEl.innerHTML = "";
      return;
    }

    const maxDay = series[series.length - 1].day;
    this.chartMaxDayEl.textContent = String(maxDay);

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
        return `<text x="${x.toFixed(1)}" y="${height - 5}" text-anchor="${anchor}" font-size="9" fill="currentColor" opacity="0.65">${label}</text>`;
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
