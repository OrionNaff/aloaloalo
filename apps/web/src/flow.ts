import type { Map as MLMap } from 'maplibre-gl';

/**
 * Chevrons flowing along the route, Google-Maps-navigation style, drawn on a canvas over the map.
 * Positions come from the live camera every frame, so they stay glued to the route while zooming,
 * panning or turning the globe.
 */
const SPACING = 44; // px between arrows
const SPEED = 54; // px per second

export class FlowOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private coords: [number, number][] = []; // [lon, lat]
  private raf = 0;
  private t0 = performance.now();
  private shownAt = 0;
  private still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  constructor(private map: MLMap) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'flow-canvas';
    map.getCanvasContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    const tick = () => { this.draw(); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }

  /** [lat, lon] pairs, like the rest of the app. Empty = no arrows. */
  setRoute(latLon: [number, number][], delayMs = 1100) {
    this.coords = latLon.map(([lat, lon]) => [lon, lat]);
    this.shownAt = performance.now() + delayMs;
  }

  destroy() { cancelAnimationFrame(this.raf); this.canvas.remove(); }

  private draw() {
    const { canvas, ctx, map } = this;
    const c = map.getCanvas();
    const w = c.clientWidth, h = c.clientHeight, dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const now = performance.now();
    if (this.coords.length < 2 || now < this.shownAt) return;
    ctx.globalAlpha = Math.min(1, (now - this.shownAt) / 600);

    const off = this.still ? 0 : (((now - this.t0) / 1000) * SPEED) % SPACING;
    const pad = 30;
    // Thin the line to ~1 point per 2 px on screen: cheap at any zoom, invisible difference.
    let prev = map.project(this.coords[0] as [number, number]);
    let dist = 0;
    ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#fff'; ctx.shadowColor = 'rgba(10,61,145,.9)'; ctx.shadowBlur = 3;
    ctx.beginPath();
    for (let i = 1; i < this.coords.length; i++) {
      const p = map.project(this.coords[i] as [number, number]);
      const dx = p.x - prev.x, dy = p.y - prev.y;
      const len = Math.hypot(dx, dy);
      if (len < 2 && i < this.coords.length - 1) continue;
      const s0 = dist, s1 = dist + len;
      const out = (prev.x < -pad && p.x < -pad) || (prev.x > w + pad && p.x > w + pad)
        || (prev.y < -pad && p.y < -pad) || (prev.y > h + pad && p.y > h + pad);
      if (!out && len > 0.5 && len < 4000) {
        const ux = dx / len, uy = dy / len;
        for (let d = Math.ceil((s0 - off) / SPACING) * SPACING + off; d < s1; d += SPACING) {
          const t = (d - s0) / len;
          const x = prev.x + dx * t, y = prev.y + dy * t;
          // chevron ">" pointing along the route
          ctx.moveTo(x - ux * 3 - uy * 4, y - uy * 3 + ux * 4);
          ctx.lineTo(x + ux * 2, y + uy * 2);
          ctx.lineTo(x - ux * 3 + uy * 4, y - uy * 3 - ux * 4);
        }
      }
      dist = s1;
      prev = p;
    }
    ctx.stroke();
  }
}
