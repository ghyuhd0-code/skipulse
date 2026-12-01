/**
 * Gentle, Non-Intrusive Alpine Snowfall Background Layer
 * Runs at low visual opacity with pointer-events: none so it never interferes with UI.
 */

export class GentleSnowfall {
  constructor(canvas, theme = 'snow') {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.theme = theme;
    this.flakes = [];
    this.rafId = null;
    this.w = 0;
    this.h = 0;

    this._resize();
    this._initFlakes();
    window.addEventListener('resize', () => this._resize());
    this.start();
  }

  setTheme(theme) {
    this.theme = theme === 'sunset' ? 'sunset' : 'snow';
  }

  _resize() {
    const rect = this.canvas.parentElement
      ? this.canvas.parentElement.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = rect.width;
    this.h = rect.height;
    this.canvas.width = Math.max(1, Math.round(this.w * dpr));
    this.canvas.height = Math.max(1, Math.round(this.h * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _initFlakes() {
    const count = 42; // Light, calm snowfall — never busy or distracting
    this.flakes = [];
    for (let i = 0; i < count; i++) {
      this.flakes.push({
        x: Math.random() * (this.w || 430),
        y: Math.random() * (this.h || 900),
        r: 1.1 + Math.random() * 2.1,
        vy: 0.28 + Math.random() * 0.55,
        vx: -0.18 + Math.random() * 0.36,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.35 + Math.random() * 0.45,
      });
    }
  }

  start() {
    if (this.rafId) return;
    const loop = () => {
      this._step();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _step() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);

    const isSunset = this.theme === 'sunset';
    for (const f of this.flakes) {
      f.phase += 0.014;
      f.y += f.vy;
      f.x += f.vx + Math.sin(f.phase) * 0.22;

      if (f.y > this.h + 6) {
        f.y = -6;
        f.x = Math.random() * this.w;
      }
      if (f.x < -6) f.x = this.w + 6;
      if (f.x > this.w + 6) f.x = -6;

      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      if (isSunset) {
        ctx.fillStyle = `rgba(255, 232, 220, ${(f.alpha * 0.55).toFixed(2)})`;
      } else {
        // Soft luminous snow flake with subtle ice-blue halo so it shows gently on ice-crust background
        ctx.fillStyle = `rgba(255, 255, 255, ${(f.alpha * 0.9).toFixed(2)})`;
      }
      ctx.fill();
    }
  }
}
