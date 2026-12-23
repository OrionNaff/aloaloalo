/** Route in the URL: #r=<base64url JSON>, so a link opens the same pickup / delivery plan. */
import type { Place } from './geo';

export type StopKind = 'pickup' | 'delivery';
export interface RouteStop { id: string; place: Place | null; kind: StopKind; dwellMin: number }
export interface SharedRoute { start: Place | null; stops: RouteStop[] }

const enc = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));

const pl = (p: Place) => [+p.lat.toFixed(5), +p.lon.toFixed(5), p.label, p.sub];
const unpl = (a: any): Place | null =>
  Array.isArray(a) && typeof a[0] === 'number' && typeof a[1] === 'number'
    ? { lat: a[0], lon: a[1], label: String(a[2] ?? ''), sub: String(a[3] ?? '') } : null;

export const newStopId = () => Math.random().toString(36).slice(2, 9);

export function routeLink(r: SharedRoute): string {
  const body = {
    s: r.start ? pl(r.start) : null,
    p: r.stops.filter((x) => x.place).map((x) => [...pl(x.place!), x.kind === 'pickup' ? 0 : 1, x.dwellMin]),
  };
  return `${location.origin}${location.pathname}#r=${enc(JSON.stringify(body))}`;
}

/** Reads and removes #r=… from the address bar. */
export function takeLinkRoute(): SharedRoute | null {
  const m = /#r=([\w-]+)/.exec(location.hash);
  if (!m) return null;
  try {
    const j = JSON.parse(dec(m[1]));
    const stops: RouteStop[] = (j.p ?? []).map((a: any[]) => ({
      id: newStopId(), place: unpl(a), kind: a[4] === 0 ? 'pickup' : 'delivery', dwellMin: Number(a[5]) || 0,
    })).filter((x: RouteStop) => x.place);
    history.replaceState(null, '', location.pathname + location.search);
    if (!stops.length) return null;
    return { start: unpl(j.s), stops };
  } catch {
    return null;
  }
}
