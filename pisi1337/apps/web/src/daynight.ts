/**
 * Real-time day / night like Apple Maps: on the night side the map shows NASA's "Black Marble"
 * (city lights at night), on the day side the satellite picture, with a soft twilight between.
 * Sun position from the standard low-precision solar formulas (good to ~0.01°).
 */

const RAD = Math.PI / 180;
const BLACK_MARBLE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8';
/** Highest zoom NASA serves the night lights at; the map stretches them beyond. */
export const NIGHT_MAX_ZOOM = 8;

export interface Sun { decRad: number; raDeg: number; gmstDeg: number }

export function sunAt(ms: number): Sun {
  const n = ms / 86_400_000 + 2440587.5 - 2451545.0; // days since J2000
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const decRad = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const raDeg = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) / RAD;
  const gmstDeg = ((18.697374558 + 24.06570982441908 * n) % 24) * 15;
  return { decRad, raDeg, gmstDeg };
}

/** Sun altitude in degrees at a point. */
export function sunAltitude(ms: number, lat: number, lon: number): number {
  const s = sunAt(ms);
  const H = (s.gmstDeg + lon - s.raDeg) * RAD;
  const phi = lat * RAD;
  return Math.asin(Math.sin(phi) * Math.sin(s.decRad) + Math.cos(phi) * Math.cos(s.decRad) * Math.cos(H)) / RAD;
}

// Night starts at sunset (sun 0.83° under the horizon) and is full at the end of nautical twilight (-12°).
const S_DAY = Math.sin(-0.83 * RAD);
const S_NIGHT = Math.sin(-12 * RAD);

/**
 * One 256 px web-mercator tile of the night side: NASA night lights where the sun is down,
 * transparent where it is up, faded through twilight.
 */
export async function renderNightTile(z: number, x: number, y: number, ms: number, signal?: AbortSignal): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const res = await fetch(`${BLACK_MARBLE}/${z}/${y}/${x}.png`, { signal });
  if (!res.ok) return createImageBitmap(canvas); // nothing there (e.g. beyond the poles): empty tile
  ctx.drawImage(await createImageBitmap(await res.blob()), 0, 0, 256, 256);

  const img = ctx.getImageData(0, 0, 256, 256);
  const d = img.data;
  const sun = sunAt(ms);
  const sd = Math.sin(sun.decRad), cd = Math.cos(sun.decRad);
  const n = 2 ** z;
  const cosH = new Float32Array(256);
  for (let px = 0; px < 256; px++) {
    const lon = ((x + (px + 0.5) / 256) / n) * 360 - 180;
    cosH[px] = Math.cos((sun.gmstDeg + lon - sun.raDeg) * RAD);
  }
  for (let py = 0; py < 256; py++) {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (py + 0.5) / 256)) / n)));
    const sp = Math.sin(lat) * sd, cp = Math.cos(lat) * cd;
    for (let px = 0; px < 256; px++) {
      const s = sp + cp * cosH[px]; // sine of the sun altitude
      let t = (S_DAY - s) / (S_DAY - S_NIGHT);
      t = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
      const i = (py * 256 + px) * 4 + 3;
      d[i] = Math.round(d[i] * t * 0.97);
    }
  }
  ctx.putImageData(img, 0, 0);
  return createImageBitmap(canvas);
}
