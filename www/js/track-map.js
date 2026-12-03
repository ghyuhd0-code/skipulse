/**
 * Interactive 2D Flat Track Map (Canvas, HiDPI)
 *
 * - Draws the flat top-down trajectory:
 *     WHITE (#FFFFFF) = flat terrain
 *     RED   (#FF453A) = uphill / climb
 *     BLUE  (#2997FF) = downhill / descent
 * - Supports 2-point along-track Distance Measurement ("Посчитать расстояние"):
 *     Tapping the canvas snaps Point А and Point Б to the nearest points on the drawn route
 *     and highlights the exact curved stretch between them!
 */

const MAP_THEMES = {
  snow: {
    bg: '#162032',
    grid: 'rgba(226, 232, 240, 0.08)',
    emptyText: 'rgba(226, 232, 240, 0.65)',
    compassBg: 'rgba(15, 23, 42, 0.82)',
    scaleColor: 'rgba(241, 245, 249, 0.85)',
  },
  sunset: {
    bg: '#1A1024',
    grid: 'rgba(255, 200, 170, 0.08)',
    emptyText: 'rgba(248, 210, 190, 0.65)',
    compassBg: 'rgba(32, 18, 44, 0.88)',
    scaleColor: 'rgba(255, 235, 220, 0.85)',
  },
};

const TRACK_COLORS = {
  flat: '#FFFFFF',
  uphill: '#FF453A',
  downhill: '#2997FF',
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
    this.onPickPoint = options.onPickPoint || null;

    this.points = [];
    this.descents = [];
    this.showPeakBadges = true;
    this.measure = { active: false, idxA: null, idxB: null };

    this.autoFit = true;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;

    this._dragging = false;
    this._movedPx = 0;
    this._lastDrag = { x: 0, y: 0 };
    this._lastTransform = null;

    this._bindInteractions();
  }

  setTheme(themeName) {
    this.themeName = themeName === 'sunset' ? 'sunset' : 'snow';
    this.render();
  }

  setMeasureState(state) {
    this.measure = {
      active: Boolean(state?.active),
      idxA: Number.isInteger(state?.idxA) ? state.idxA : null,
      idxB: Number.isInteger(state?.idxB) ? state.idxB : null,
    };
    if (this.canvas) {
      this.canvas.style.cursor = this.measure.active ? 'crosshair' : 'grab';
    }
    this.render();
  }

  _bindInteractions() {
    this.canvas.addEventListener('pointerdown', (e) => {
      this._dragging = true;
      this._movedPx = 0;
      this._lastDrag = { x: e.clientX, y: e.clientY };
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch { /* ignore */ }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._lastDrag.x;
      const dy = e.clientY - this._lastDrag.y;
      this._lastDrag = { x: e.clientX, y: e.clientY };
      this._movedPx += Math.hypot(dx, dy);

      if (this._movedPx > 5) {
        this.autoFit = false;
        this.panX += dx;
        this.panY += dy;
        this.render();
      }
    });

    const endPointer = (e, isTapCandidate) => {
      if (!this._dragging) return;
      this._dragging = false;
      if (isTapCandidate && this.measure.active && this._movedPx <= 7 && this.points.length >= 2) {
        const picked = this._findNearestPointIndex(e.clientX, e.clientY);
        if (picked !== null && this.onPickPoint) {
          this.onPickPoint(picked);
        }
      }
    };

    this.canvas.addEventListener('pointerup', (e) => endPointer(e, true));
    this.canvas.addEventListener('pointercancel', (e) => endPointer(e, false));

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

  _findNearestPointIndex(clientX, clientY) {
    if (!this._lastTransform || this.points.length < 2) return null;
    const rect = this.canvas.getBoundingClientRect();
    const tx = clientX - rect.left;
    const ty = clientY - rect.top;
    const { toScreenX, toScreenY } = this._lastTransform;

    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < this.points.length; i++) {
      const px = toScreenX(this.points[i].x);
      const py = toScreenY(this.points[i].y);
      const d2 = (px - tx) * (px - tx) + (py - ty) * (py - ty);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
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
    if (!canvas) return;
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
      this._lastTransform = null;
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
    this._lastTransform = { toScreenX, toScreenY };

    this._drawColorTrack(ctx, toScreenX, toScreenY, true);
    this._drawColorTrack(ctx, toScreenX, toScreenY, false);

    // Highlight measured segment along the track if A & B are selected!
    this._drawMeasureOverlay(ctx, toScreenX, toScreenY);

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
    if (this.showPeakBadges && !this.measure.active && this.descents.length > 0) {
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

    // Current / Finish arrow
    const last = this.points[this.points.length - 1];
    const prev = this.points[Math.max(0, this.points.length - 3)];
    const lx = toScreenX(last.x);
    const ly = toScreenY(last.y);

    ctx.beginPath();
    ctx.arc(lx, ly, 11, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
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

    // Draw Measure Pins A & B on top of everything so they are unmistakable!
    this._drawMeasurePins(ctx, toScreenX, toScreenY);

    this._drawCompass(ctx, W - 26, 26, th.compassBg);
    this._drawScaleBar(ctx, 14, H - 16, scale, th.scaleColor);

    ctx.restore();
  }

  _drawMeasureOverlay(ctx, toX, toY) {
    const { idxA, idxB } = this.measure;
    if (idxA === null || idxB === null) return;
    if (idxA < 0 || idxB < 0 || idxA >= this.points.length || idxB >= this.points.length) return;

    const lo = Math.min(idxA, idxB);
    const hi = Math.max(idxA, idxB);
    if (lo === hi) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer glow
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.42)';
    ctx.lineWidth = 12;
    ctx.moveTo(toX(this.points[lo].x), toY(this.points[lo].y));
    for (let k = lo + 1; k <= hi; k++) {
      ctx.lineTo(toX(this.points[k].x), toY(this.points[k].y));
    }
    ctx.stroke();

    // Crisp gold highlight line
    ctx.beginPath();
    ctx.strokeStyle = '#FACC15';
    ctx.lineWidth = 4.6;
    ctx.moveTo(toX(this.points[lo].x), toY(this.points[lo].y));
    for (let k = lo + 1; k <= hi; k++) {
      ctx.lineTo(toX(this.points[k].x), toY(this.points[k].y));
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawMeasurePins(ctx, toX, toY) {
    const drawPin = (idx, letter, bg, fg) => {
      if (idx === null || idx < 0 || idx >= this.points.length) return;
      const pt = this.points[idx];
      const px = toX(pt.x);
      const py = toY(pt.y);

      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, 15, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(250, 204, 21, 0.25)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, 10.5, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();

      ctx.fillStyle = fg;
      ctx.font = '900 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(letter, px, py + 0.5);
      ctx.restore();
    };

    drawPin(this.measure.idxA, 'А', '#10B981', '#FFFFFF');
    drawPin(this.measure.idxB, 'Б', '#F59E0B', '#0F172A');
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
    ctx.font = '500 12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Проедьте заезд или выберите прошлый во вкладке «Заезды»', W / 2, H / 2);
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
