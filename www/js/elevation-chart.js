/**
 * Clean Positive-Wave Elevation Profile Chart (Canvas, HiDPI)
 *
 * - Fits ALL mountains in the trip (1, 3, 10+ peaks) cleanly onto ONE screen
 *   with zero scrolling, rendered as a smooth positive wave above a baseline.
 * - NO meter or distance axes on the left or bottom — pure visual wave +
 *   critical local MAX speed callouts on every single descent!
 * - Adapts seamlessly to both Ice-Crust (snow) and Sunset (dark) themes.
 */

const THEMES = {
  snow: {
    bg: 'rgba(240, 249, 255, 0.72)',
    baseline: 'rgba(14, 116, 144, 0.18)',
    emptyLine: 'rgba(2, 132, 199, 0.22)',
    emptyText: '#475569',
    fillTop: 'rgba(14, 165, 233, 0.26)',
    fillMid: 'rgba(56, 189, 248, 0.11)',
    fillBot: 'rgba(240, 249, 255, 0.02)',
    selectBand: 'rgba(2, 132, 199, 0.14)',
    uphill: '#EF4444',
    downhill: '#0284C7',
    flat: '#64748B',
    globalAccent: '#D97706',
    globalPillBg: '#FFFBEB',
    globalPillText: '#B45309',
    localAccent: '#0284C7',
    localPillBg: '#FFFFFF',
    localPillText: '#0369A1',
    dotStroke: '#FFFFFF',
    crosshair: 'rgba(15, 23, 42, 0.35)',
    hoverDot: '#0F172A',
  },
  sunset: {
    bg: '#1D1226',
    baseline: 'rgba(255, 196, 160, 0.16)',
    emptyLine: 'rgba(255, 138, 76, 0.25)',
    emptyText: 'rgba(248, 210, 190, 0.6)',
    fillTop: 'rgba(255, 122, 69, 0.32)',
    fillMid: 'rgba(236, 72, 153, 0.12)',
    fillBot: 'rgba(29, 18, 38, 0.02)',
    selectBand: 'rgba(255, 138, 76, 0.16)',
    uphill: '#FF5A5F',
    downhill: '#38BDF8',
    flat: '#FFF5EB',
    globalAccent: '#FFB800',
    globalPillBg: 'rgba(56, 30, 14, 0.94)',
    globalPillText: '#FFD166',
    localAccent: '#FF8A4C',
    localPillBg: 'rgba(38, 20, 46, 0.94)',
    localPillText: '#FFE4D6',
    dotStroke: '#1D1226',
    crosshair: 'rgba(255, 230, 210, 0.5)',
    hoverDot: '#FFF5EB',
  },
};

export class ElevationProfileChart {
  constructor(canvas, onHoverPoint = null, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onHoverPoint = onHoverPoint;
    this.compact = Boolean(options.compact);
    this.themeName = options.theme || 'snow';

    this.points = [];
    this.descents = [];
    this.hoverIndex = -1;
    this.highlightedDescentId = null;

    if (!this.compact) {
      this._bindEvents();
    }
  }

  setTheme(themeName) {
    this.themeName = themeName === 'sunset' ? 'sunset' : 'snow';
    this.render();
  }

  _bindEvents() {
    const handlePointer = (clientX) => {
      if (this.points.length < 2) return;
      const rect = this.canvas.getBoundingClientRect();
      const padX = 12;
      const chartW = rect.width - padX * 2;
      if (chartW <= 0) return;

      const t = Math.max(0, Math.min(1, (clientX - rect.left - padX) / chartW));
      const maxDist = this.points[this.points.length - 1].distanceM || 1;
      const targetDist = t * maxDist;

      let lo = 0;
      let hi = this.points.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.points[mid].distanceM < targetDist) lo = mid + 1;
        else hi = mid;
      }

      this.hoverIndex = lo;
      this.render();
      if (this.onHoverPoint) this.onHoverPoint(this.points[lo]);
    };

    this.canvas.addEventListener('pointermove', (e) => handlePointer(e.clientX));
    this.canvas.addEventListener('pointerdown', (e) => handlePointer(e.clientX));
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverIndex = -1;
      this.render();
      if (this.onHoverPoint) this.onHoverPoint(null);
    });
  }

  setData(points, descents) {
    this.points = points || [];
    this.descents = descents || [];
    this.render();
  }

  highlightDescent(descentId) {
    this.highlightedDescentId = descentId;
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

    const th = THEMES[this.themeName] || THEMES.snow;
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);

    // Clean full-bleed margins (no meter/distance axes!)
    const padX = 12;
    const padT = this.compact ? 26 : 36;
    const padB = 12;
    const chartW = W - padX * 2;
    const chartH = H - padT - padB;
    const baseY = padT + chartH;

    // Positive-wave baseline
    ctx.strokeStyle = th.baseline;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    ctx.lineTo(W - padX, baseY);
    ctx.stroke();

    if (this.points.length < 2) {
      this._renderEmpty(ctx, W, H, baseY, padX, th);
      ctx.restore();
      return;
    }

    // Normalize altitude strictly into positive wave [0 .. 1] above baseline
    let minAlt = Infinity;
    let maxAlt = -Infinity;
    for (const p of this.points) {
      if (p.altitude < minAlt) minAlt = p.altitude;
      if (p.altitude > maxAlt) maxAlt = p.altitude;
    }
    const altRange = Math.max(20, maxAlt - minAlt);
    const maxDist = Math.max(10, this.points[this.points.length - 1].distanceM);

    const toX = (distM) => padX + (distM / maxDist) * chartW;
    const toY = (alt) => {
      const norm = Math.max(0, (alt - minAlt) / altRange); // [0..1], strictly positive above baseline
      return baseY - norm * (chartH * 0.94);
    };

    // Highlight band if user clicked a descent in the list
    if (this.highlightedDescentId !== null) {
      const sel = this.descents.find((d) => d.id === this.highlightedDescentId);
      if (sel) {
        const x1 = toX(this.points[sel.startIndex].distanceM);
        const x2 = toX(this.points[sel.endIndex].distanceM);
        ctx.fillStyle = th.selectBand;
        ctx.fillRect(x1, padT, Math.max(2, x2 - x1), chartH);
      }
    }

    // Downsample gently if huge point count (e.g. 10 mountains) for crisp silky rendering
    const step = Math.max(1, Math.floor(this.points.length / Math.max(180, chartW)));

    // 1. Positive-wave mountain gradient fill
    const grad = ctx.createLinearGradient(0, padT, 0, baseY);
    grad.addColorStop(0, th.fillTop);
    grad.addColorStop(0.65, th.fillMid);
    grad.addColorStop(1, th.fillBot);

    ctx.beginPath();
    ctx.moveTo(toX(this.points[0].distanceM), baseY);
    for (let i = 0; i < this.points.length; i += step) {
      ctx.lineTo(toX(this.points[i].distanceM), toY(this.points[i].altitude));
    }
    const lastPt = this.points[this.points.length - 1];
    ctx.lineTo(toX(lastPt.distanceM), toY(lastPt.altitude));
    ctx.lineTo(toX(lastPt.distanceM), baseY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // 2. Smooth color-coded wave line (Red = uphill, Blue = downhill, Silver/White = flat)
    const manyPeaks = this.descents.length >= 6;
    ctx.lineWidth = manyPeaks ? 2.0 : (this.compact ? 2.4 : 2.8);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let segStart = 0;
    while (segStart < this.points.length - 1) {
      const terrain = this.points[segStart + 1].terrain;
      let segEnd = segStart + 1;
      while (segEnd < this.points.length - 1 && this.points[segEnd + 1].terrain === terrain) {
        segEnd++;
      }

      ctx.beginPath();
      ctx.strokeStyle =
        terrain === 'uphill' ? th.uphill : terrain === 'downhill' ? th.downhill : th.flat;
      ctx.moveTo(toX(this.points[segStart].distanceM), toY(this.points[segStart].altitude));
      for (let k = segStart + 1; k <= segEnd; k += step) {
        ctx.lineTo(toX(this.points[k].distanceM), toY(this.points[k].altitude));
      }
      ctx.lineTo(toX(this.points[segEnd].distanceM), toY(this.points[segEnd].altitude));
      ctx.stroke();
      segStart = segEnd;
    }

    // 3. Critical Point Dots & Local MAX Speed Labels on EVERY descent (scales smartly for 1..10+ mountains!)
    const placedBoxes = [];
    const dense = this.descents.length >= 6;

    for (let idx = 0; idx < this.descents.length; idx++) {
      const d = this.descents[idx];
      const pt = d.maxPoint;
      if (!pt) continue;

      const px = toX(pt.distanceM);
      const py = toY(pt.altitude);
      const isGlobal = d.isGlobalMax;
      const isSelected = d.id === this.highlightedDescentId;
      const accent = isGlobal ? th.globalAccent : th.localAccent;

      // Subtle dashed stem down to baseline
      ctx.save();
      ctx.setLineDash([2.5, 2.5]);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = isSelected ? 0.85 : 0.35;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px, baseY);
      ctx.stroke();
      ctx.restore();

      // Critical point dot on the descent slope
      const dotR = dense ? (isGlobal ? 3.8 : 3.0) : (isGlobal ? 4.6 : 3.8);
      ctx.beginPath();
      ctx.arc(px, py, dotR, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = th.dotStroke;
      ctx.stroke();

      // Compact, non-overlapping speed label
      const badgeText = dense
        ? `${isGlobal ? '★' : ''}${Math.round(d.maxSpeedKmh)}`
        : this.compact
          ? `${isGlobal ? '★ ' : ''}${d.maxSpeedKmh.toFixed(1)}`
          : `${isGlobal ? '★ ' : ''}${d.maxSpeedKmh.toFixed(2)}`;

      const fontSize = dense ? (this.compact ? 8.5 : 9.5) : (this.compact ? 9.5 : 10.5);
      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const textW = ctx.measureText(badgeText).width;
      const pillW = textW + (dense ? 7 : 11);
      const pillH = dense ? 15 : (this.compact ? 17 : 20);

      let bx = Math.max(4, Math.min(W - pillW - 4, px - pillW / 2));
      // Alternate vertical offset slightly when dense (e.g. 10 peaks) so badges sit cleanly like a wave
      const baseOffset = dense ? (idx % 2 === 0 ? 7 : 22) : 9;
      let by = Math.max(3, py - pillH - baseOffset);

      for (const box of placedBoxes) {
        const overlapX = bx < box.x + box.w + 2 && bx + pillW + 2 > box.x;
        const overlapY = by < box.y + box.h + 2 && by + pillH + 2 > box.y;
        if (overlapX && overlapY) {
          by = Math.max(2, box.y - pillH - 2);
        }
      }
      placedBoxes.push({ x: bx, y: by, w: pillW, h: pillH });

      // Thin connector to dot
      ctx.strokeStyle = accent;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(px, py - dotR);
      ctx.lineTo(Math.max(bx + 4, Math.min(bx + pillW - 4, px)), by + pillH);
      ctx.stroke();

      // Pill badge
      this._roundRect(ctx, bx, by, pillW, pillH, 5);
      ctx.fillStyle = isGlobal ? th.globalPillBg : th.localPillBg;
      ctx.fill();
      ctx.lineWidth = isGlobal || isSelected ? 1.3 : 1;
      ctx.strokeStyle = accent;
      ctx.stroke();

      ctx.fillStyle = isGlobal ? th.globalPillText : th.localPillText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, bx + pillW / 2, by + pillH / 2 + 0.5);
    }

    // 4. Interactive hover crosshair (full mode)
    if (!this.compact && this.hoverIndex >= 0 && this.hoverIndex < this.points.length) {
      const hp = this.points[this.hoverIndex];
      const hx = toX(hp.distanceM);
      const hy = toY(hp.altitude);

      ctx.strokeStyle = th.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, baseY);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fillStyle = th.hoverDot;
      ctx.fill();
      ctx.strokeStyle = th.dotStroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.restore();
  }

  _renderEmpty(ctx, W, H, baseY, padX, th) {
    // Draw a subtle positive sine-wave preview silhouette
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = th.emptyLine;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const usableW = W - padX * 2;
    const amp = (H - 38) * 0.55;
    for (let i = 0; i <= 80; i++) {
      const t = i / 80;
      const x = padX + t * usableW;
      const wave = Math.abs(Math.sin(t * Math.PI * 3));
      const y = baseY - wave * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = th.emptyText;
    ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Волна гор и точки MAX появятся во время поездки', W / 2, H / 2 - 4);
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
