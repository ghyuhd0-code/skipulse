/**
 * Clean Positive-Wave Elevation Profile Chart (Canvas, HiDPI)
 *
 * - Fits ALL mountains in the trip (1, 3, 10+ peaks) onto ONE screen
 *   with smooth, rounded hilltops and valleys (zero sharp triangles!).
 * - Uses multi-pass cosine/Gaussian altitude envelope smoothing + quadratic Bezier
 *   curve rendering so both tops and bottoms of every hill are smoothly rounded.
 */

const THEMES = {
  snow: {
    bg: 'rgba(240, 249, 255, 0.72)',
    baseline: 'rgba(14, 116, 144, 0.18)',
    emptyLine: 'rgba(2, 132, 199, 0.25)',
    emptyText: '#475569',
    fillTop: 'rgba(14, 165, 233, 0.28)',
    fillMid: 'rgba(56, 189, 248, 0.12)',
    fillBot: 'rgba(240, 249, 255, 0.02)',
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
  },
  sunset: {
    bg: '#1D1226',
    baseline: 'rgba(255, 196, 160, 0.16)',
    emptyLine: 'rgba(255, 138, 76, 0.28)',
    emptyText: 'rgba(248, 210, 190, 0.65)',
    fillTop: 'rgba(255, 122, 69, 0.32)',
    fillMid: 'rgba(236, 72, 153, 0.12)',
    fillBot: 'rgba(29, 18, 38, 0.02)',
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
  },
};

export class ElevationProfileChart {
  constructor(canvas, _onHoverPoint = null, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.compact = Boolean(options.compact);
    this.themeName = options.theme || 'snow';

    this.points = [];
    this.descents = [];
  }

  setTheme(themeName) {
    this.themeName = themeName === 'sunset' ? 'sunset' : 'snow';
    this.render();
  }

  setData(points, descents) {
    this.points = points || [];
    this.descents = descents || [];
    this.render();
  }

  /**
   * Resamples altitude onto an even distance grid and applies multi-pass symmetric smoothing
   * so sharp lift-to-slope apexes (/\) and valley bottoms (\/) become smooth rounded curves!
   */
  _buildRoundedWaveNodes(padX, chartW, baseY, chartH) {
    const pts = this.points;
    const maxDist = Math.max(10, pts[pts.length - 1].distanceM);
    const numPeaks = Math.max(1, this.descents.length);
    const gridCount = Math.min(220, Math.max(90, Math.round(chartW * 0.6)));

    const gridDist = new Float64Array(gridCount);
    const gridAlt = new Float64Array(gridCount);
    const gridTerrain = new Array(gridCount);

    let srcIdx = 0;
    for (let g = 0; g < gridCount; g++) {
      const d = (g / (gridCount - 1)) * maxDist;
      gridDist[g] = d;

      while (srcIdx < pts.length - 2 && pts[srcIdx + 1].distanceM < d) {
        srcIdx++;
      }
      const a = pts[srcIdx];
      const b = pts[Math.min(pts.length - 1, srcIdx + 1)];
      const span = Math.max(0.001, b.distanceM - a.distanceM);
      const t = Math.max(0, Math.min(1, (d - a.distanceM) / span));
      gridAlt[g] = a.altitude + (b.altitude - a.altitude) * t;
      gridTerrain[g] = t < 0.5 ? a.terrain : b.terrain;
    }

    // Smooth peaks & troughs with 4 passes of symmetric moving-cosine kernel
    // Radius scales inversely with peak count so 10 peaks remain distinct yet smoothly rounded at the crest!
    const radius = Math.max(3, Math.min(11, Math.round(gridCount / Math.max(12, numPeaks * 6.2))));
    let cur = gridAlt;
    for (let pass = 0; pass < 4; pass++) {
      const next = new Float64Array(gridCount);
      for (let i = 0; i < gridCount; i++) {
        let sum = 0;
        let wSum = 0;
        for (let k = -radius; k <= radius; k++) {
          const j = Math.max(0, Math.min(gridCount - 1, i + k));
          const w = 0.5 * (1 + Math.cos((Math.PI * k) / (radius + 1)));
          sum += cur[j] * w;
          wSum += w;
        }
        next[i] = sum / wSum;
      }
      cur = next;
    }

    let minA = Infinity;
    let maxA = -Infinity;
    for (let i = 0; i < gridCount; i++) {
      if (cur[i] < minA) minA = cur[i];
      if (cur[i] > maxA) maxA = cur[i];
    }
    const rangeA = Math.max(12, maxA - minA);

    const nodes = new Array(gridCount);
    for (let i = 0; i < gridCount; i++) {
      const norm = Math.max(0, Math.min(1, (cur[i] - minA) / rangeA));
      nodes[i] = {
        distM: gridDist[i],
        x: padX + (gridDist[i] / maxDist) * chartW,
        y: baseY - norm * (chartH * 0.92),
        terrain: gridTerrain[i],
      };
    }

    const sampleYAtDist = (distM) => {
      const f = Math.max(0, Math.min(gridCount - 1, (distM / maxDist) * (gridCount - 1)));
      const i0 = Math.floor(f);
      const i1 = Math.min(gridCount - 1, i0 + 1);
      const frac = f - i0;
      return nodes[i0].y + (nodes[i1].y - nodes[i0].y) * frac;
    };

    return { nodes, maxDist, sampleYAtDist };
  }

  _traceSmoothCurve(ctx, sliceNodes, moveFirst = true) {
    if (sliceNodes.length === 0) return;
    if (moveFirst) {
      ctx.moveTo(sliceNodes[0].x, sliceNodes[0].y);
    } else {
      ctx.lineTo(sliceNodes[0].x, sliceNodes[0].y);
    }
    if (sliceNodes.length === 1) return;
    if (sliceNodes.length === 2) {
      ctx.lineTo(sliceNodes[1].x, sliceNodes[1].y);
      return;
    }
    for (let i = 1; i < sliceNodes.length - 1; i++) {
      const midX = (sliceNodes[i].x + sliceNodes[i + 1].x) * 0.5;
      const midY = (sliceNodes[i].y + sliceNodes[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(sliceNodes[i].x, sliceNodes[i].y, midX, midY);
    }
    const last = sliceNodes[sliceNodes.length - 1];
    ctx.lineTo(last.x, last.y);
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

    const th = THEMES[this.themeName] || THEMES.snow;
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const W = rect.width;
    const H = rect.height;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);

    const padX = 12;
    const padT = 26;
    const padB = 12;
    const chartW = W - padX * 2;
    const chartH = H - padT - padB;
    const baseY = padT + chartH;

    // Baseline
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

    const { nodes, maxDist, sampleYAtDist } = this._buildRoundedWaveNodes(padX, chartW, baseY, chartH);

    // 1. Rounded mountain gradient fill
    const grad = ctx.createLinearGradient(0, padT, 0, baseY);
    grad.addColorStop(0, th.fillTop);
    grad.addColorStop(0.65, th.fillMid);
    grad.addColorStop(1, th.fillBot);

    ctx.beginPath();
    ctx.moveTo(nodes[0].x, baseY);
    this._traceSmoothCurve(ctx, nodes, false);
    ctx.lineTo(nodes[nodes.length - 1].x, baseY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // 2. Smooth rounded color-coded stroke (Red = uphill, Blue = downhill, Gray/White = flat)
    // Determine local slope sign directly on smoothed wave so colors transition cleanly right over rounded crests!
    const manyPeaks = this.descents.length >= 6;
    ctx.lineWidth = manyPeaks ? 2.1 : 2.6;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const nodeTerrain = nodes.map((n, idx) => {
      const prev = nodes[Math.max(0, idx - 1)];
      const next = nodes[Math.min(nodes.length - 1, idx + 1)];
      const dy = next.y - prev.y; // negative y means going UP on canvas!
      if (dy < -0.55) return 'uphill';
      if (dy > 0.55) return 'downhill';
      return 'flat';
    });

    let segStart = 0;
    while (segStart < nodes.length - 1) {
      const tType = nodeTerrain[segStart + 1];
      let segEnd = segStart + 1;
      while (segEnd < nodes.length - 1 && nodeTerrain[segEnd + 1] === tType) {
        segEnd++;
      }

      ctx.beginPath();
      ctx.strokeStyle =
        tType === 'uphill' ? th.uphill : tType === 'downhill' ? th.downhill : th.flat;
      this._traceSmoothCurve(ctx, nodes.slice(segStart, segEnd + 1), true);
      ctx.stroke();

      segStart = segEnd;
    }

    // 3. Critical Point Dots & Local MAX Speed Labels on every descent
    const placedBoxes = [];
    const dense = this.descents.length >= 6;

    for (let idx = 0; idx < this.descents.length; idx++) {
      const d = this.descents[idx];
      const pt = d.maxPoint;
      if (!pt) continue;

      const px = padX + (pt.distanceM / maxDist) * chartW;
      const py = sampleYAtDist(pt.distanceM);
      const isGlobal = d.isGlobalMax;
      const accent = isGlobal ? th.globalAccent : th.localAccent;

      ctx.save();
      ctx.setLineDash([2.5, 2.5]);
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px, baseY);
      ctx.stroke();
      ctx.restore();

      const dotR = dense ? (isGlobal ? 3.8 : 3.0) : (isGlobal ? 4.6 : 3.8);
      ctx.beginPath();
      ctx.arc(px, py, dotR, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = th.dotStroke;
      ctx.stroke();

      const badgeText = dense
        ? `${isGlobal ? '★' : ''}${Math.round(d.maxSpeedKmh)}`
        : `${isGlobal ? '★ ' : ''}${d.maxSpeedKmh.toFixed(1)}`;

      const fontSize = dense ? 8.5 : 9.5;
      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const textW = ctx.measureText(badgeText).width;
      const pillW = textW + (dense ? 7 : 11);
      const pillH = dense ? 15 : 17;

      let bx = Math.max(4, Math.min(W - pillW - 4, px - pillW / 2));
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

      ctx.strokeStyle = accent;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(px, py - dotR);
      ctx.lineTo(Math.max(bx + 4, Math.min(bx + pillW - 4, px)), by + pillH);
      ctx.stroke();

      this._roundRect(ctx, bx, by, pillW, pillH, 5);
      ctx.fillStyle = isGlobal ? th.globalPillBg : th.localPillBg;
      ctx.fill();
      ctx.lineWidth = isGlobal ? 1.3 : 1;
      ctx.strokeStyle = accent;
      ctx.stroke();

      ctx.fillStyle = isGlobal ? th.globalPillText : th.localPillText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, bx + pillW / 2, by + pillH / 2 + 0.5);
    }

    ctx.restore();
  }

  _renderEmpty(ctx, W, H, baseY, padX, th) {
    // Pure rounded cosine hills (both peaks and valleys smoothly curved!)
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = th.emptyLine;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    const usableW = W - padX * 2;
    const amp = (H - 40) * 0.54;
    for (let i = 0; i <= 100; i++) {
      const t = i / 100;
      const x = padX + t * usableW;
      const wave = 0.5 * (1 - Math.cos(t * Math.PI * 6));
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
