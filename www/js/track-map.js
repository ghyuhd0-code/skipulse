/**
 * Interactive 2D Flat Track Map (Canvas, HiDPI)
 *
 * Draws the flat top-down trajectory live as the skier moves:
 *   - WHITE line  (#FFFFFF) = flat terrain (ровный участок)
 *   - RED line    (#FF453A) = uphill / climb (подъём)
 *   - BLUE line   (#2997FF) = downhill / descent (спуск)
 *
 * Uses a high-contrast alpine radar surface in both Snow & Sunset themes
 * so the WHITE flat line, RED climb line, and BLUE descent line remain 100% vivid.
 */

const MAP_THEMES = {
  snow: {
    bg: '#162032',          // crisp dark slate-blue alpine radar so white/red/blue pop cleanly
    grid: 'rgba(226, 232, 240, 0.08)',
    emptyText: 'rgba(226, 232, 240, 0.6)',
    compassBg: 'rgba(15, 23, 42, 0.82)',
    scaleColor: 'rgba(241, 245, 249, 0.85)',
  },
  sunset: {
    bg: '#1A1024',          // warm alpine twilight dusk plate
    grid: 'rgba(255, 200, 170, 0.08)',
    emptyText: 'rgba(248, 210, 190, 0.6)',
    compassBg: 'rgba(32, 18, 44, 0.88)',
    scaleColor: 'rgba(255, 235, 220, 0.85)',
  },
};

const TRACK_COLORS = {
  flat: '#FFFFFF',     // Белая — ровно
  uphill: '#FF453A',   // Красная — подъём
  downhill: '#2997FF', // Синяя — спуск
};

const TRACK_GLOW = {
  flat: 'rgba(255, 255, 255, 0.28)',
  uphill: 'rgba(255, 69, 58, 0.36)',
  downhill: 'rgba(41, 151, 255, 0.36)',
};

export class FlatTrackMap {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.themeName = options.theme || 'snow';

    this.points = [];
    this.descents = [];
    this.showPeakBadges = true;

    this.autoFit = true;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;

    this._dragging = false;
    this._lastDrag = { x: 0, y: 0 };

    this._bindInteractions();
  }

  setTheme(themeName) {
    this.themeName = themeName === 'sunset' ? 'sunset' : 'snow';
    this.render();
  }

  _bindInteractions() {
    this.canvas.addEventListener('pointerdown', (e) => {
      this._dragging = true;
      this._lastDrag = { x: e.clientX, y: e.clientY };
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._lastDrag.x;
      const dy = e.clientY - this._lastDrag.y;
      this._lastDrag = { x: e.clientX, y: e.clientY };
      this.autoFit = false;
      this.panX += dx;
      this.panY += dy;
      this.render();
    });

    const endDrag = () => {
      this._dragging = false;
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        this.zoomBy(factor);
      },
      { passive: false }
    );
  }

  zoomBy(factor) {
    this.autoFit = false;
    this.zoom = Math.max(0.35, Math.min(12, this.zoom * factor));
    this.render();
  }

  resetView() {
    this.autoFit = true;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.render();
  }

  setShowPeakBadges(show) {
    this.showPeakBadges = show;
    this.render();
  }

  setData(points, descents) {
    this.points = points || [];
    this.descents = descents || [];
    this.render();
  }

  render() {
    const canvas = this.canvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const th = MAP_THEMES[this.themeName] || MAP_THEMES.snow;
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);
    this._drawBackgroundGrid(ctx, W, H, th.grid);

    if (this.points.length < 2) {
      this._drawEmpty(ctx, W, H, th.emptyText);
      this._drawCompass(ctx, W - 26, 26, th.compassBg);
      ctx.restore();
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of this.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const pad = 42;
    const worldW = Math.max(40, maxX - minX);
    const worldH = Math.max(40, maxY - minY);
    const baseScale = Math.min((W - pad * 2) / worldW, (H - pad * 2) / worldH);
    const scale = baseScale * (this.autoFit ? 1 : this.zoom);

    const centerWorldX = (minX + maxX) / 2;
    const centerWorldY = (minY + maxY) / 2;

    const offsetX = W / 2 + (this.autoFit ? 0 : this.panX);
    const offsetY = H / 2 + (this.autoFit ? 0 : this.panY);

    const toScreenX = (mx) => offsetX + (mx - centerWorldX) * scale;
    const toScreenY = (my) => offsetY - (my - centerWorldY) * scale;

    this._drawColorTrack(ctx, toScreenX, toScreenY, true);
    this._drawColorTrack(ctx, toScreenX, toScreenY, false);

    // Start marker ("S")
    const p0 = this.points[0];
    const sx = toScreenX(p0.x);
    const sy = toScreenY(p0.y);
    ctx.beginPath();
    ctx.arc(sx, sy, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#10B981';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = th.bg;
    ctx.stroke();
    ctx.fillStyle = '#080C14';
    ctx.font = '800 9px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('S', sx, sy + 0.5);

    // Critical local max speed markers
    if (this.showPeakBadges && this.descents.length > 0) {
      for (const d of this.descents) {
        const pt = d.maxPoint;
        if (!pt) continue;
        const px = toScreenX(pt.x);
        const py = toScreenY(pt.y);
        const isGlobal = d.isGlobalMax;
        const accent = isGlobal ? '#FFB800' : '#38BDF8';

        ctx.beginPath();
        ctx.arc(px, py, isGlobal ? 6.5 : 5, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = th.bg;
        ctx.stroke();

        const label = isGlobal
          ? `★ ${d.maxSpeedKmh.toFixed(1)}`
          : `#${d.id} ${d.maxSpeedKmh.toFixed(1)}`;
        ctx.font = '700 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const tw = ctx.measureText(label).width;
        const bw = tw + 12;
        const bh = 18;
        const bx = Math.max(6, Math.min(W - bw - 6, px - bw / 2));
        const by = Math.max(6, py - bh - 9);

        this._roundRect(ctx, bx, by, bw, bh, 5);
        ctx.fillStyle = isGlobal ? 'rgba(42, 31, 6, 0.92)' : 'rgba(10, 22, 38, 0.92)';
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = accent;
        ctx.stroke();

        ctx.fillStyle = isGlobal ? '#FFD166' : '#E0F2FE';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + bw / 2, by + bh / 2 + 0.5);
      }
    }

    // Current live position arrow
    const last = this.points[this.points.length - 1];
    const prev = this.points[Math.max(0, this.points.length - 3)];
    const lx = toScreenX(last.x);
    const ly = toScreenY(last.y);

    ctx.beginPath();
    ctx.arc(lx, ly, 12, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.fill();

    const angle = Math.atan2(-(last.y - prev.y), last.x - prev.x);
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5, -5);
    ctx.lineTo(-2.5, 0);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = th.bg;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    this._drawCompass(ctx, W - 26, 26, th.compassBg);
    this._drawScaleBar(ctx, 14, H - 16, scale, th.scaleColor);

    ctx.restore();
  }

  _drawColorTrack(ctx, toX, toY, isGlow) {
    const pts = this.points;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = isGlow ? 8.5 : 3.2;

    let i = 0;
    while (i < pts.length - 1) {
      const terrain = pts[i + 1].terrain;
      let j = i + 1;
      while (j < pts.length - 1 && pts[j + 1].terrain === terrain) {
        j++;
      }

      ctx.beginPath();
      ctx.strokeStyle = isGlow
        ? TRACK_GLOW[terrain] || TRACK_GLOW.flat
        : TRACK_COLORS[terrain] || TRACK_COLORS.flat;
      ctx.moveTo(toX(pts[i].x), toY(pts[i].y));
      for (let k = i + 1; k <= j; k++) {
        ctx.lineTo(toX(pts[k].x), toY(pts[k].y));
      }
      ctx.stroke();

      i = j;
    }
  }

  _drawBackgroundGrid(ctx, W, H, gridColor) {
    const step = 32;
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < W; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (let y = step; y < H; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();
  }

  _drawCompass(ctx, cx, cy, bg) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, cy - 9);
    ctx.lineTo(cx - 3.2, cy - 2);
    ctx.lineTo(cx + 3.2, cy - 2);
    ctx.closePath();
    ctx.fillStyle = '#FF453A';
    ctx.fill();

    ctx.fillStyle = '#E2E8F0';
    ctx.font = '700 8px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', cx, cy);
    ctx.restore();
  }

  _drawScaleBar(ctx, x, y, pxPerMeter, color) {
    if (!pxPerMeter || !Number.isFinite(pxPerMeter)) return;
    const candidates = [25, 50, 100, 200, 500, 1000, 2000, 5000];
    let chosenM = 100;
    for (const m of candidates) {
      const px = m * pxPerMeter;
      if (px >= 48 && px <= 125) {
        chosenM = m;
        break;
      }
      if (px < 48) chosenM = m;
    }
    const barW = Math.max(30, Math.min(130, chosenM * pxPerMeter));
    const label = chosenM >= 1000 ? `${chosenM / 1000} км` : `${chosenM} м`;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y);
    ctx.lineTo(x + barW, y);
    ctx.lineTo(x + barW, y - 4);
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(label, x + 2, y - 6);
    ctx.restore();
  }

  _drawEmpty(ctx, W, H, color) {
    ctx.fillStyle = color;
    ctx.font = '500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Плоская трасса (белый / красный / синий) рисуется в движении', W / 2, H / 2);
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
