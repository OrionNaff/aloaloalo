/**
 * Geocoding (Photon / OpenStreetMap) and routing (OSRM), USA only.
 * Both are free public services with no API key; fine for a dispatcher tool,
 * but for heavy traffic switch to a paid provider or self-hosted instance.
 */

export const TRUCK_MPH = 55;
const M_PER_MI = 1609.344;

/** Lower-48 + a bit of margin: the map never leaves this box. */
export const US_BOUNDS: [[number, number], [number, number]] = [[18, -135], [53, -60]];
const PHOTON_BBOX = '-125.5,24,-66.5,49.5';

export interface Place {
  label: string;
  sub: string;
  lat: number;
  lon: number;
  /** typed as coordinates: pick resolves the nearest place name */
  coords?: boolean;
  /** matched down to the house number */
  exact?: boolean;
}

export interface Route {
  /** [lat, lon] pairs */
  coords: [number, number][];
  miles: number;
  /** pure driving time at TRUCK_MPH, minutes */
  truckMin: number;
  via: string;
  /** miles of each leg between consecutive points */
  legMiles: number[];
}

function placeFrom(f: any): Place | null {
  const p = f?.properties ?? {};
  if (p.countrycode && p.countrycode !== 'US') return null;
  const [lon, lat] = f.geometry?.coordinates ?? [];
  if (typeof lat !== 'number') return null;
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const name = p.name ?? street ?? '';
  const city = p.city ?? (p.type === 'city' ? '' : p.county ?? '');
  const label = name || street || city || p.state || 'Point';
  const sub = [name && street && name !== street ? street : '', city !== label ? city : '', p.state, p.postcode]
    .filter(Boolean).join(', ');
  return { label, sub, lat, lon, exact: !!p.housenumber };
}

const STATE_CODES: Record<string, string> = {
  AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
  ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts',
  MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia',
};

const STATE_CODE: Record<string, string> = Object.fromEntries(Object.entries(STATE_CODES).map(([c, n]) => [n, c]));

/** "3750 N 5th St ...", "12-14 Main Street", "4500B W Hwy 30": starts with a house number and a street word. */
export const looksLikeAddress = (q: string) => /^\s*\d+[a-z]?(-\d+)?\s+[a-z0-9]/i.test(q) && /[a-z]{2,}/i.test(q);

const cache = new Map<string, Place[]>();
const cacheKey = (q: string) => q.trim().toLowerCase().replace(/[.,]+/g, ' ').replace(/\s+/g, ' ');

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  if (signal?.aborted) { rej(new Error('aborted')); return; }
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
});

/** Same building? (two services, slightly different points) */
const near = (a: Place, b: Place, m = 250) => haversine([a.lat, a.lon], [b.lat, b.lon]) * M_PER_MI < m;

/**
 * Live search: every service reports as soon as it answers, so the list fills in fast.
 * Street addresses also go to OSM Nominatim (exact house) and the US Census geocoder
 * (every US address range, abbreviations like N / St / Hwy understood); exact matches come first.
 */
export async function searchLive(q: string, signal: AbortSignal | undefined, onUpdate: (list: Place[], done: boolean) => void): Promise<void> {
  const key = cacheKey(q);
  const hit = cache.get(key);
  if (hit) { onUpdate(hit, true); return; }
  const addr = looksLikeAddress(q);
  let census: Place[] = [], nom: Place[] = [], fuzzy: Place[] = [];
  const merged = () => {
    const exact: Place[] = [];
    for (const c of census) {
      // Census writes the address the way people do (3750 N 5th St); OSM has the exact building
      const o = nom.find((n) => near(n, c, 400));
      exact.push(o?.exact ? { ...c, lat: o.lat, lon: o.lon } : c);
    }
    for (const n of nom) if (!exact.some((e) => near(e, n, 400))) exact.push(n);
    const rest = fuzzy.filter((f) => !exact.some((e) => near(e, f, 150)));
    return [...exact, ...rest].slice(0, 7);
  };
  const emit = () => { if (!signal?.aborted) { const l = merged(); if (l.length) onUpdate(l, false); } };
  const jobs: Promise<unknown>[] = [photonSearch(q, signal).then((r) => { fuzzy = r; emit(); }).catch(() => {})];
  if (addr) {
    jobs.push(censusSearch(q, signal).then((r) => { census = r; emit(); }).catch(() => {}));
    jobs.push(nominatimSearch(q, signal).then((r) => { nom = r; emit(); }).catch(() => {}));
  }
  await Promise.all(jobs);
  if (signal?.aborted) return;
  let list = merged();
  if (!list.length && !addr) { // Photon down or nothing: OSM search, then the plain city list
    nom = await nominatimSearch(q, signal).catch(() => []);
    list = merged();
    if (!list.length) list = await cityFallback(q, signal).catch(() => []);
  }
  if (signal?.aborted) return;
  if (list.length) cache.set(key, list);
  onUpdate(list, true);
}

/** Whole result at once (voice input etc.). */
export function searchPlaces(q: string, signal?: AbortSignal): Promise<Place[]> {
  return new Promise((res) => { void searchLive(q, signal, (l, done) => { if (done) res(l); }).catch(() => res([])); });
}

// ---- OSM Nominatim: exact buildings; its rules ask for at most 1 request per second ----
let nomFree = 0;
async function nominatimSearch(q: string, signal?: AbortSignal): Promise<Place[]> {
  const wait = Math.max(0, nomFree - Date.now());
  nomFree = Math.max(Date.now(), nomFree) + 1000;
  if (wait) await sleep(wait, signal);
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&countrycodes=us&addressdetails=1&limit=5`;
  const r = await fetch(url, { signal: anySignal(signal, 7000) });
  if (!r.ok) throw new Error(`nominatim ${r.status}`);
  const j = await r.json() as any[];
  return j.map((x) => {
    const a = x.address ?? {};
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    const city = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.suburb ?? a.county ?? '';
    const st = STATE_CODE[a.state] ?? a.state ?? '';
    const title = street || x.name || city || String(x.display_name).split(',')[0];
    const sub = [title !== city ? city : '', [st, a.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return { label: title, sub, lat: +x.lat, lon: +x.lon, exact: !!a.house_number };
  });
}

// ---- US Census geocoder: no CORS, so JSONP (a <script> from geocoding.geo.census.gov) ----
let jsonpN = 0;
function jsonp<T>(url: string, signal?: AbortSignal, timeout = 7000): Promise<T> {
  return new Promise((res, rej) => {
    const name = `__geo${++jsonpN}`;
    const w = window as unknown as Record<string, unknown>;
    const sc = document.createElement('script');
    const end = () => { clearTimeout(timer); w[name] = () => { /* late answer after abort */ }; sc.remove(); };
    const timer = setTimeout(() => { end(); rej(new Error('timeout')); }, timeout);
    w[name] = (d: T) => { end(); delete w[name]; res(d); };
    sc.onerror = () => { end(); rej(new Error('jsonp')); };
    signal?.addEventListener('abort', () => { end(); rej(new Error('aborted')); }, { once: true });
    sc.src = `${url}&callback=${name}`;
    document.head.appendChild(sc);
  });
}

const DIRS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW']);
/** "3750 N 5TH ST" -> "3750 N 5th St", "N LAS VEGAS" -> "North Las Vegas" */
function tidy(s: string, city = false): string {
  const words = s.toLowerCase().split(/\s+/).filter(Boolean).map((w, i) => {
    const up = w.toUpperCase();
    if (city && i === 0 && /^[nsew]$/.test(w)) return { n: 'North', s: 'South', e: 'East', w: 'West' }[w]!;
    if (!city && DIRS.has(up)) return up;
    if (/^\d/.test(w)) return w; // 5th, 101, 12a
    return w.replace(/(^|[-'])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
  });
  return words.join(' ');
}

async function censusSearch(q: string, signal?: AbortSignal): Promise<Place[]> {
  await sleep(120, signal); // a moment of quiet while the user is still typing
  type M = { matchedAddress: string; coordinates: { x: number; y: number }; addressComponents: { city: string; state: string; zip: string } };
  const d = await jsonp<{ result: { addressMatches: M[] } }>(
    `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=jsonp`, signal);
  return (d.result?.addressMatches ?? []).slice(0, 3).map((m) => {
    const c = m.addressComponents;
    const street = tidy(m.matchedAddress.split(',')[0]);
    return { label: street, sub: `${tidy(c.city, true)}, ${c.state} ${c.zip}`.trim(), lat: m.coordinates.y, lon: m.coordinates.x, exact: true };
  });
}

function anySignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  signal?.addEventListener('abort', () => ac.abort(), { once: true });
  ac.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
  return ac.signal;
}

async function cityFallback(q: string, signal?: AbortSignal): Promise<Place[]> {
  // "Houston, TX" / "Houston Texas" -> name + state filter
  const m = /^(.*?)[,\s]+([A-Za-z]{2}|[A-Za-z ]{4,})$/.exec(q.trim());
  let name = q.trim(), state = '';
  if (m) {
    const code = m[2].trim().toUpperCase();
    const full = STATE_CODES[code] ?? Object.values(STATE_CODES).find((x) => x.toLowerCase() === m[2].trim().toLowerCase());
    if (full) { name = m[1].trim(); state = full; }
  }
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&countryCode=US`, { signal });
  if (!r.ok) throw new Error(`search: ${r.status}`);
  const j = await r.json() as { results?: { name: string; admin1?: string; latitude: number; longitude: number }[] };
  return (j.results ?? [])
    .filter((x) => !state || x.admin1 === state)
    .slice(0, 6)
    .map((x) => ({ label: x.name, sub: [x.admin1, 'United States'].filter(Boolean).join(', '), lat: x.latitude, lon: x.longitude }));
}

async function photonSearch(q: string, signal?: AbortSignal): Promise<Place[]> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=en&bbox=${PHOTON_BBOX}`;
  // a hung search server must not freeze the input: the other services answer meanwhile
  const r = await fetch(url, { signal: anySignal(signal, 4500) });
  if (!r.ok) throw new Error(`search: ${r.status}`);
  const j = await r.json();
  const out: Place[] = [];
  const seen = new Set<string>();
  for (const f of j.features ?? []) {
    const p = placeFrom(f);
    if (!p) continue;
    const k = `${p.label}|${p.sub}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(p);
    if (out.length >= 6) break;
  }
  return out;
}

/** null = the point is outside the USA. */
export async function reversePlace(lat: number, lon: number): Promise<Place | null> {
  const fallback: Place = { label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, sub: 'map point', lat, lon };
  let j: any;
  try {
    const r = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&lang=en`, { signal: AbortSignal.timeout(6000) });
    j = await r.json();
  } catch {
    return fallback; // offline: trust the click
  }
  const f = j.features?.[0];
  if (!f) return null;
  const p = placeFrom(f);
  return p ? { ...p, lat, lon } : null;
}

/**
 * Route through all points in order. With exactly 2 points OSRM also returns up to 2 alternatives
 * (it does not offer alternatives for multi-stop routes).
 */
export async function getRoutes(points: Place[], signal?: AbortSignal): Promise<Route[]> {
  const coords = points.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coords}`
    + `?overview=full&geometries=geojson&steps=true&alternatives=${points.length === 2}`;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`route: ${r.status}`);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error('route not found');
  return j.routes.map((rt: any): Route => {
    const miles = rt.distance / M_PER_MI;
    return {
      coords: rt.geometry.coordinates.map(([lon, lat]: number[]) => [lat, lon]),
      miles,
      truckMin: (miles / TRUCK_MPH) * 60,
      via: mainRoads(rt),
      legMiles: (rt.legs ?? []).map((l: any) => l.distance / M_PER_MI),
    };
  });
}

/** "I-40, I-15": the roads the route spends the most distance on. */
function mainRoads(rt: any): string {
  const by = new Map<string, number>();
  for (const leg of rt.legs ?? []) {
    for (const s of leg.steps ?? []) {
      const ref = (s.ref || '').split(';')[0].trim();
      if (!ref) continue;
      by.set(ref, (by.get(ref) ?? 0) + s.distance);
    }
  }
  return [...by.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k]) => k).join(', ');
}

/** Cumulative distance (any unit, consistent) along [lat,lon] points, for placing things by miles. */
export function cumulative(coords: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < coords.length; i++) {
    out.push(out[i - 1] + haversine(coords[i - 1], coords[i]));
  }
  return out;
}

export function haversine(a: [number, number], b: [number, number]): number {
  const R = 3958.8; // miles
  const toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR;
  const dLon = (b[1] - a[1]) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Point at `miles` along the route (scaled to the route's own length). */
export function pointAtMiles(route: Route, cum: number[], miles: number): [number, number] {
  const total = cum[cum.length - 1] || 1;
  const target = Math.max(0, Math.min(1, miles / route.miles)) * total;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] < target) lo = m; else hi = m; }
  const span = cum[hi] - cum[lo] || 1;
  const t = (target - cum[lo]) / span;
  const a = route.coords[lo], b = route.coords[hi];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export interface Coords { lat: number; lon: number; inUS: boolean }

/** Rough box around the 50 states (Alaska, Hawaii, Puerto Rico included). */
function inUSBox(lat: number, lon: number) {
  return lat >= 17.5 && lat <= 72 && lon >= -180 && lon <= -64;
}

/**
 * Digits pasted without a decimal point ("28742946") get one back:
 * latitude always has 2 whole digits in the US, longitude 3 if it starts with 1 (100-180), else 2.
 */
function fixDigits(raw: string, axis: 'lat' | 'lon'): number {
  const neg = raw.startsWith('-');
  const d = raw.replace(/^[-+]/, '');
  if (d.includes('.') || d.length < 5) return Number(raw);
  const whole = axis === 'lon' && d[0] === '1' ? 3 : 2;
  const v = Number(`${d.slice(0, whole)}.${d.slice(whole)}`);
  return neg ? -v : v;
}

/**
 * Reads coordinates in almost any form a dispatcher pastes:
 *  "32.7767, -96.7970", "(32.7767 -96.7970)", "32.7767° N 96.7970° W",
 *  "N32.7767 W96.7970", "32°46'36\"N 96°47'49\"W", "lat: 32.77 lng: -96.79",
 *  "32,7767 -96,7970" (comma decimals), and digits without the point: "(32776700 -96797000)".
 * Order (lat,lon or lon,lat) and a missing minus on US longitudes are fixed automatically.
 * Returns null if the text is not coordinates (an address, a city name…).
 */
export function parseCoords(input: string): Coords | null {
  let s = input.toUpperCase().replace(/[()[\]{}<>]/g, ' ')
    .replace(/\b(LATITUDE|LONGITUDE|LAT|LNG|LON|LONG)\b\s*[:=]?/g, ' ')
    .replace(/[′’]/g, "'").replace(/[″”]/g, '"').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // Anything besides numbers, separators and N/S/E/W means it is an address, not coordinates.
  if (/[^\d\s.,°'"+\-NSEW;:/]/.test(s)) return null;
  if (/[NSEW]{2,}/.test(s.replace(/\s/g, ''))) return null;
  // European decimals: "32,7767 -96,7970" (no dots at all, comma between digits, space between values).
  if (!s.includes('.') && /\d,\d+\s*[;/ ]\s*[-+NSEW]?\s*\d+,\d/.test(s)) s = s.replace(/(\d),(\d)/g, '$1.$2');

  type Part = { v: number; raw: string; hemi?: string; dms: boolean };
  const parts: Part[] = [];
  const re = /([NSEW])?\s*([-+]?\d+(?:\.\d+)?)\s*(?:°\s*(?:(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*"\s*)?)?)?\s*([NSEW])?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    if (m[0].trim() === '') { re.lastIndex++; continue; }
    const hemi = m[1] || m[5];
    if (m[3] !== undefined) {
      const deg = Math.abs(Number(m[2])) + Number(m[3]) / 60 + (m[4] ? Number(m[4]) / 3600 : 0);
      parts.push({ v: m[2].startsWith('-') ? -deg : deg, raw: m[2], hemi, dms: true });
    } else {
      parts.push({ v: Number(m[2]), raw: m[2], hemi, dms: false });
    }
    if (parts.length > 2) return null;
  }
  if (parts.length !== 2) return null;

  const val = (p: Part, axis: 'lat' | 'lon') => {
    let v = p.dms ? p.v : fixDigits(p.raw, axis);
    if (p.hemi === 'S' || p.hemi === 'W') v = -Math.abs(v);
    if (p.hemi === 'N' || p.hemi === 'E') v = Math.abs(v);
    return v;
  };
  const axisOf = (p: Part) => (p.hemi === 'N' || p.hemi === 'S' ? 'lat' : p.hemi === 'E' || p.hemi === 'W' ? 'lon' : null);

  const [a, b] = parts;
  const ax = axisOf(a), bx = axisOf(b);
  const tries: [Part, Part][] = ax === 'lon' || bx === 'lat' ? [[b, a]] : ax === 'lat' || bx === 'lon' ? [[a, b]] : [[a, b], [b, a]];
  let best: Coords | null = null;
  for (const [pl, po] of tries) {
    const lat = val(pl, 'lat');
    let lon = val(po, 'lon');
    // A US longitude written without the minus ("32.77, 96.79").
    if (!po.hemi && lon > 0 && inUSBox(lat, -lon)) lon = -lon;
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) continue;
    const c = { lat, lon, inUS: inUSBox(lat, lon) };
    if (c.inUS) return c;
    best ??= c;
  }
  return best;
}

export const fmtCoords = (lat: number, lon: number) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

/** When the truck passes `mile`, from the HOS plan segments (drive segments carry the miles). */
export function timeAtMile(segments: { type: string; startMs: number; minutes: number; miles: number; milesFromStart: number }[], mile: number, etaMs: number): number {
  for (const s of segments) {
    if (s.type !== 'drive' || s.miles <= 0) continue;
    if (mile <= s.milesFromStart + s.miles + 1e-6) {
      const f = Math.max(0, Math.min(1, (mile - s.milesFromStart) / s.miles));
      return s.startMs + f * s.minutes * 60_000;
    }
  }
  return etaMs;
}
