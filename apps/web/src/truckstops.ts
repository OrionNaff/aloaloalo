/** Truck stops (Pilot / Flying J, Love's, TA / Petro…) near a point, from OpenStreetMap via Overpass. */

export interface TruckStop {
  id: string;
  name: string;
  brand: string;
  lat: number;
  lon: number;
  /** miles from the point it was searched around */
  dist: number;
  /** index of the point it belongs to */
  near: number;
}

const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const TRY_MS = 15_000;
const BRANDS = "Pilot|Flying J|Love's|Loves|TA|TravelCenters|Petro|Sapp Bros|Kwik Trip|Roady's|AMBEST|Bosselman|Town Pump|Maverik|Buc-ee's|Speedway|Sheetz|Casey's|QuikTrip|Wawa";
const RADIUS_M = 40_000; // ~25 mi

function haversineMi(a: number, b: number, c: number, d: number) {
  const R = 3958.8, r = Math.PI / 180;
  const x = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export function brandKey(s: TruckStop): string {
  const b = `${s.brand} ${s.name}`.toLowerCase();
  if (b.includes('pilot') || b.includes('flying j')) return 'pilot';
  if (b.includes('love')) return 'loves';
  if (/\bta\b|travelcenters|petro/.test(b)) return 'ta';
  return 'other';
}

export async function findTruckStops(points: { lat: number; lon: number }[], perPoint = 4, signal?: AbortSignal): Promise<TruckStop[]> {
  if (!points.length) return [];
  const around = (p: { lat: number; lon: number }) => `(around:${RADIUS_M},${p.lat.toFixed(5)},${p.lon.toFixed(5)})`;
  const parts = points.flatMap((p) => [
    `nwr${around(p)}["amenity"="fuel"]["hgv"="yes"];`,
    `nwr${around(p)}["amenity"="fuel"]["brand"~"^(${BRANDS})",i];`,
    `nwr${around(p)}["amenity"="truck_stop"];`,
  ]);
  const q = `[out:json][timeout:25];(${parts.join('')});out center tags 300;`;
  let data: any = null;
  let lastErr: unknown = null;
  for (const url of MIRRORS) {
    // Each mirror gets 15 s, then the next one is tried.
    const ac = new AbortController();
    const stop = () => ac.abort();
    signal?.addEventListener('abort', stop);
    const timer = setTimeout(stop, TRY_MS);
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: ac.signal });
      if (!r.ok) { lastErr = new Error(`truck stops: ${r.status}`); continue; }
      data = await r.json(); // a busy mirror may answer 200 with an XML error: json() throws, next mirror
      break;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
  if (!data) throw lastErr ?? new Error('truck stops unavailable');

  const all: TruckStop[] = [];
  for (const el of data.elements ?? []) {
    const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number') continue;
    const tg = el.tags ?? {};
    const brand = tg.brand ?? '';
    const name = tg.name ?? brand ?? 'Truck stop';
    // nearest search point
    let near = 0, dist = Infinity;
    points.forEach((p, i) => { const d = haversineMi(p.lat, p.lon, lat, lon); if (d < dist) { dist = d; near = i; } });
    all.push({ id: `${el.type}/${el.id}`, name: name || 'Truck stop', brand, lat, lon, dist, near });
  }
  // Big truck-stop chains first, then distance; keep a few per point.
  const score = (s: TruckStop) => (brandKey(s) === 'other' ? 15 : 0) + s.dist;
  const out: TruckStop[] = [];
  points.forEach((_, i) => {
    const kept: TruckStop[] = [];
    all.filter((s) => s.near === i).sort((a, b) => score(a) - score(b)).forEach((s) => {
      // The same station is often mapped twice (a point and the lot outline): same name within ~1 mi.
      const dup = kept.some((k) => k.name === s.name && haversineMi(k.lat, k.lon, s.lat, s.lon) < 1);
      if (dup || kept.length >= perPoint) return;
      kept.push(s); out.push(s);
    });
  });
  return out;
}
