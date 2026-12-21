/**
 * Forecast timeline bar controller (Day 1 = Next 24h through Day N, plus GloFAS operational windows
 * and play/pause animation).
 */

import { formatCalendarDate, formatDateRange } from "./dates.js";

const WINDOW_RANGES = {
  "1-3d": [1, 3],
  "4-10d": [4, 10],
  "11-15d": [11, 15],
  "11-30d": [11, 30],
};

export function syncSliderProgress(slider) {
  slider.style.setProperty("--attr-min", slider.min || "0");
  slider.style.setProperty("--attr-max", slider.max || "100");
  slider.style.setProperty("--control-value", slider.value);
}

export class TimelineController {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.summaries = [];
    this.mode = "day"; // "day" | "window"
    this.currentDay = 1;
    this.currentWindow = null;
    this.playTimer = null;

    this.daySlider = document.getElementById("day-slider");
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
    const maxDay = metadata.lead_days.length ? metadata.lead_days[metadata.lead_days.length - 1] : 15;
    this.daySlider.min = "1";
    this.daySlider.max = String(maxDay);
    this.daySlider.value = "1";
    this.maxDayLabel.textContent = `Day ${maxDay}`;
    syncSliderProgress(this.daySlider);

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
    this.playBtn.setAttribute("aria-label", "Pause forecast animation");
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
    this.playBtn.setAttribute("aria-label", "Play forecast animation");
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
      const titles = {
        "1-3d": "Days 1–3 (Short-Range)",
        "4-10d": "Days 4–10 (Medium-Range)",
        "11-15d": "Days 11–15 (Extended-Range)",
      };
      this.horizonLabel.textContent = titles[this.currentWindow] || `Window ${this.currentWindow}`;

      const bounds = WINDOW_RANGES[this.currentWindow];
      const inRange = bounds
        ? this.summaries.filter((s) => s.day >= bounds[0] && s.day <= bounds[1])
        : [];
      if (inRange.length) {
        const rangeLabel = formatDateRange(inRange[0].valid_date, inRange[inRange.length - 1].valid_date);
        this.validDateLabel.textContent = `${rangeLabel} · Peak risk`;
      } else {
        this.validDateLabel.textContent = "Peak flood risk across window";
      }
      this.daySlider.setAttribute("aria-valuetext", `${this.horizonLabel.textContent}, ${this.validDateLabel.textContent}`);
      return;
    }

    const summary = this.summaries.find((s) => s.day === this.currentDay);
    const label = this.currentDay === 1 ? "Day 1 (Next 24h)" : `Day ${this.currentDay} (+${this.currentDay * 24}h)`;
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
