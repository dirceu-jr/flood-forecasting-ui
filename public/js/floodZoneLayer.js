/**
 * Geographic-scale Flood Zone Layer inspired by Google Flood Hub's continuous risk wash.
 *
 * Unlike fixed-pixel heatmaps (which shatter into isolated blurry dots at high zoom),
 * this layer projects each active H3 flood-risk cell using a real-world geographic
 * radius (meters -> pixels per zoom) and merges overlapping cells on an offscreen
 * canvas per severity tier so adjacent flooded river segments form smooth, continuous,
 * flat-alpha watershed zones at every zoom level (zoom 3 through zoom 12).
 */

const METERS_PER_PIXEL_EQUATOR_Z0 = 156543.03392;

// Geographic influence radius in meters matched to H3 center-to-center spacing
// so neighboring active cells along a river corridor fuse smoothly without gaps.
const RADIUS_METERS_BY_RES = {
  4: 28500, // Res 4 avg spacing ~39 km
  5: 11800, // Res 5 avg spacing ~14.8 km
};

/**
 * Custom Leaflet Layer that draws merged geographic-scale translucent flood zones
 * onto a viewport-sized canvas inside Leaflet's overlayPane.
 */
export class GeographicFloodZoneLayer extends L.Layer {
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

    // Composite the entire merged silhouette once at flat alpha (zero overlapping circle seams)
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

    this._drawMergedBand(
      bandAll,
      baseRadiusPx * 1.12,
      outerBlur,
      outerColor,
      this._isDark ? 0.3 : 0.34,
    );

    this._drawMergedBand(
      bandHigh,
      baseRadiusPx * 0.82,
      innerBlur,
      midColor,
      this._isDark ? 0.28 : 0.24,
    );

    this._drawMergedBand(
      bandSevere,
      baseRadiusPx * 0.56,
      innerBlur * 0.8,
      coreColor,
      this._isDark ? 0.38 : 0.34,
    );
  }
}
