import { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { LngLatBounds, Marker, Popup, type GeoJSONSource, type Map as MLMap, type RasterTileSource, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { formatInTz, formatTimeInTz, formatDayInTz, type Arrival, type Segment, type WorkStop } from '@hos/engine';
import { FlowOverlay } from './flow';
import { fmtDuration, useI18n } from './i18n';
import {
  cumulative, fmtCoords, getRoutes, parseCoords, pointAtMiles, reversePlace, searchPlaces, timeAtMile,
  TRUCK_MPH, type Place, type Route,
} from './geo';
import { fetchAlerts, fetchRouteWeather, iconFor, type WxAlert, type WxPoint } from './weather';
import { brandKey, findTruckStops, type TruckStop } from './truckstops';
import { newStopId, routeLink, takeLinkRoute, type RouteStop, type StopKind } from './share';
import { NIGHT_MAX_ZOOM, renderNightTile } from './daynight';
import { trafficZones } from './traffic';
import { nameVariants } from './voiceParse';
import { placeToEnglish } from './ruPlaces';
import type { TrafficZone } from '@hos/engine';
import { HUB_CITIES, SMALL_STATES, STATE_LABELS } from './states';

const LOWER48: [[number, number], [number, number]] = [[-124.8, 24.4], [-66.9, 49.4]]; // [lon, lat]
/** The map never leaves the USA: panning stops a little past the borders. */
const US_MAX: [[number, number], [number, number]] = [[-138, 17], [-52, 56]];
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const ATTR = 'Imagery &copy; Esri, NASA Black Marble · Routing OSRM · Search, truck stops &copy; OpenStreetMap · Weather Open-Meteo, NWS';
const STATES_URL = 'https://raw.githubusercontent.com/PublicaMundi/MappingAPI/master/data/geojson/us-states.json';
/** Optional: live traffic needs a TomTom key (free tier) in VITE_TOMTOM_KEY. */
const TOMTOM_KEY = (import.meta.env.VITE_TOMTOM_KEY as string | undefined) ?? '';
const DWELL_OPTIONS = [0, 30, 60, 90, 120, 180, 240, 300, 360, 480];
/** dark = satellite globe with city lights at night (like Apple Maps), light = street map. */
type Theme = 'dark' | 'light';
type LL = [number, number]; // [lat, lon], like the rest of the app

export interface MapPlan {
  segments: Segment[];
  etaMs: number;
  miles: number;
  arrivals: Arrival[];
}

const store = {
  get<T>(k: string): T | null { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : null; } catch { return null; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

/** Route from a shared link first, then the last one used here (old single-destination format migrated). */
function initialRoute(): { start: Place | null; stops: RouteStop[] } {
  const link = takeLinkRoute();
  if (link) return link;
  const v2 = store.get<{ start: Place | null; stops: RouteStop[] }>('route.v2');
  if (v2?.stops?.length) return v2;
  return { start: store.get<Place>('route.from'), stops: [{ id: newStopId(), place: store.get<Place>('route.to'), kind: 'delivery', dwellMin: 0 }] };
}

// ---- day / night: the night side is drawn tile by tile from NASA's night lights ----
// ?at=2026-12-22T23:15:00Z freezes the sun at that moment (handy to check the day/night line).
const AT = Date.parse(new URLSearchParams(location.search).get('at') ?? '');
const sunNow = () => (Number.isFinite(AT) ? AT : Date.now());
const nightBucket = () => Math.floor(sunNow() / 120_000); // redraw every 2 min
const nightUrl = () => `night://{z}/{x}/{y}?t=${nightBucket()}`;
let protocolAdded = false;
function addNightProtocol() {
  if (protocolAdded) return;
  protocolAdded = true;
  maplibregl.setWorkerUrl(workerUrl); // the bundler moves files around: tell MapLibre where its worker went
  maplibregl.addProtocol('night', async (params, ac) => {
    const m = /night:\/\/(\d+)\/(\d+)\/(\d+)\?t=(\d+)/.exec(params.url);
    if (!m) throw new Error('bad night tile');
    const ms = Number.isFinite(AT) ? AT : Number(m[4]) * 120_000;
    return { data: await renderNightTile(+m[1], +m[2], +m[3], ms, ac.signal) };
  });
}

function baseStyle(theme: Theme): StyleSpecification {
  return {
    version: 8,
    projection: { type: 'globe' },
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    sky: {
      'sky-color': '#0b1830', 'horizon-color': '#3a6fb0', 'fog-color': '#0b1830',
      'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.5, 'fog-ground-blend': 0.9,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
    },
    sources: {
      base: theme === 'dark'
        ? { type: 'raster', tiles: [`${ESRI}World_Imagery/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 19, attribution: ATTR }
        : { type: 'raster', tiles: [`${ESRI}World_Street_Map/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 19, attribution: ATTR },
      night: { type: 'raster', tiles: [nightUrl()], tileSize: 256, maxzoom: NIGHT_MAX_ZOOM },
      places: { type: 'raster', tiles: [`${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`], tileSize: 256, maxzoom: 19 },
    },
    layers: [
      { id: 'space', type: 'background', paint: { 'background-color': '#05070c' } },
      { id: 'base', type: 'raster', source: 'base', paint: { 'raster-fade-duration': 250 } },
      {
        id: 'night', type: 'raster', source: 'night',
        paint: {
          'raster-fade-duration': 600,
          // full city lights when zoomed out, gone by the time streets matter
          'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5.5, 1, 8.5, 0],
        },
      },
      // detailed map labels only once zoomed in; the zoomed-out view gets our own big state + hub labels
      ...(theme === 'dark' ? [{ id: 'places', type: 'raster' as const, source: 'places', minzoom: 4.9, paint: { 'raster-fade-duration': 250, 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4.9, 0, 5.6, 1] as maplibregl.ExpressionSpecification } }] : []),
    ],
  };
}

const TRUCK_SVG = '<svg viewBox="0 0 24 24"><path d="M3 6.5h10.5v9H3z"/><path d="M13.5 9.5h3.8l2.7 3.2v2.8h-6.5z"/><circle cx="7" cy="17" r="1.9"/><circle cx="17" cy="17" r="1.9"/></svg>';

function el(html: string): HTMLElement {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d.firstElementChild as HTMLElement;
}
const startEl = () => el(`<div class="pin pin-a"><span class="pulse"></span><span class="dot">${TRUCK_SVG}</span></div>`);
const stopEl = (kind: StopKind, text: string, final: boolean) =>
  el(`<div class="pin pin-b ${final ? 'final' : kind}"><svg viewBox="0 0 32 42"><path d="M16 1C7.7 1 1 7.6 1 15.8 1 27 16 41 16 41s15-14 15-25.2C31 7.6 24.3 1 16 1z"/></svg><b>${text}</b></div>`);
const segEl = (type: Segment['type']) => el(`<div class="seg-pin ${type}">${type === 'stop' ? '' : type === 'reset' ? '10' : '34'}</div>`);
const tsEl = (s: TruckStop) => el(`<div class="ts-pin ${brandKey(s)}">⛽</div>`);
const wxEl = (p: WxPoint) => el(`<div class="wx-chip ${p.hazard ? 'hazard' : ''}"><span>${iconFor(p)}</span>${p.tempF}°</div>`);

const short = (p: Place) => p.label.replace(/\s*\([^)]*\)$/, '');
/** "Dallas, TX": how brokers write a place. */
function cityState(p: Place): string {
  const name = short(p);
  if (/,\s*[A-Z]{2}$/.test(name)) return name;
  const parts = [name, ...(p.sub ?? '').split(',')].map((x) => x.trim()).filter(Boolean);
  for (const part of parts.slice(1)) {
    const st = STATE_LABELS.find(([code, full]) => part === code || part.toLowerCase() === full.toLowerCase());
    if (st) return `${name.split(',')[0]}, ${st[0]}`;
  }
  return name;
}
const toLonLat = (c: LL[]) => c.map(([lat, lon]) => [lon, lat] as [number, number]);
const line = (c: LL[]): GeoJSON.Feature<GeoJSON.LineString> => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: toLonLat(c) } });
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
function boundsOf(pts: LL[]) {
  const b = new LngLatBounds();
  pts.forEach(([lat, lon]) => b.extend([lon, lat]));
  return b;
}

/** Tooltip on hover (and tap): a small popup that follows a marker or a line. */
function hoverTip(map: MLMap, target: HTMLElement, at: () => [number, number], html: () => string, offset: number) {
  const p = new Popup({ closeButton: false, closeOnClick: true, className: 'map-tip', offset, maxWidth: '280px' });
  const show = () => p.setLngLat(at()).setHTML(html()).addTo(map);
  const hide = () => p.remove();
  target.addEventListener('mouseenter', show);
  target.addEventListener('mouseleave', hide);
  target.addEventListener('click', (e) => { e.stopPropagation(); if (p.isOpen()) hide(); else show(); });
  return () => { hide(); target.removeEventListener('mouseenter', show); target.removeEventListener('mouseleave', hide); };
}

class MarkerGroup {
  list: Marker[] = [];
  private undo: (() => void)[] = [];
  constructor(private map: () => MLMap | null) {}
  add(pin: HTMLElement, at: LL, opts: { z?: number; anchor?: 'center' | 'bottom'; draggable?: boolean } = {}) {
    // MapLibre moves the marker with its own transform: keep our pin's animations on an inner element.
    const element = document.createElement('div');
    element.appendChild(pin);
    if (opts.z) element.style.zIndex = String(opts.z);
    const m = new Marker({ element, anchor: opts.anchor ?? 'center', draggable: opts.draggable }).setLngLat([at[1], at[0]]).addTo(this.map()!);
    this.list.push(m);
    return m;
  }
  tip(m: Marker, html: () => string, offset: number) {
    const ll = () => { const p = m.getLngLat(); return [p.lng, p.lat] as [number, number]; };
    this.undo.push(hoverTip(this.map()!, m.getElement(), ll, html, offset));
  }
  clear() { this.undo.forEach((f) => f()); this.undo = []; this.list.forEach((m) => m.remove()); this.list = []; }
}

export function RouteMap({ tz, plan, onRoute, voiceRoute }: {
  tz: string; plan: MapPlan | null;
  /** A route said by voice: names to look up, n changes on every new phrase. */
  voiceRoute?: { from: string; to: string; n: number } | null;
  onRoute: (r: Route | null, label: string, work: WorkStop[], extra: { from: string; to: string; traffic: TrafficZone[] }) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const flowRef = useRef<FlowOverlay | null>(null);
  const getMap = () => mapRef.current;
  const groups = useMemo(() => ({
    pins: new MarkerGroup(getMap), plan: new MarkerGroup(getMap), ts: new MarkerGroup(getMap), wx: new MarkerGroup(getMap),
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const stopMarkers = useRef<Marker[]>([]);
  const { t, locale } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const fmtDur = (min: number) => fmtDuration(min, t);
  const cardRef = useRef<HTMLDivElement>(null);
  const lastFit = useRef('');
  const [ready, setReady] = useState(0); // bumps every time the style (re)loads
  const styleOk = useRef(false);

  /** Keep the route out from under the floating card: beside it on wide maps, below it on narrow ones. */
  function fitPad() {
    const map = mapRef.current!;
    const r = cardRef.current?.getBoundingClientRect();
    if (!r) return { top: 60, bottom: 60, left: 60, right: 60 };
    return map.getContainer().clientWidth >= 760
      ? { top: 50, bottom: 50, left: r.width + 50, right: 70 }
      : { top: r.height + 30, bottom: 30, left: 30, right: 50 };
  }

  const init = useMemo(initialRoute, []);
  const [start, setStart] = useState<Place | null>(init.start);
  const [stops, setStops] = useState<RouteStop[]>(init.stops);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [sel, setSel] = useState(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(() => (store.get<Theme>('map.theme') ?? 'dark'));
  const [traffic, setTraffic] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [truckStops, setTruckStops] = useState<{ state: 'idle' | 'loading' | 'ok' | 'fail'; list: TruckStop[] }>({ state: 'idle', list: [] });
  const [wx, setWx] = useState<{ state: 'idle' | 'loading' | 'ok' | 'fail'; points: WxPoint[]; alerts: WxAlert[]; beyond: boolean }>({ state: 'idle', points: [], alerts: [], beyond: false });
  const ptsRef = useRef({ start, stops });
  ptsRef.current = { start, stops };
  const statesGj = useRef<GeoJSON.FeatureCollection | null>(null);

  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(i); }, []);
  useEffect(() => { store.set('route.v2', { start, stops }); }, [start, stops]);

  const active = stops.filter((s) => s.place);
  const setStopPlace = (id: string, place: Place | null) => setStops((xs) => xs.map((x) => (x.id === id ? { ...x, place } : x)));

  // ---- map, once ----
  useEffect(() => {
    addNightProtocol();
    const map = new maplibregl.Map({
      container: boxRef.current!,
      style: baseStyle(theme),
      bounds: LOWER48, fitBoundsOptions: { padding: 30 },
      maxBounds: US_MAX, minZoom: 3.2, maxZoom: 18.5, maxPitch: 0,
      attributionControl: false, renderWorldCopies: false, fadeDuration: 200,
    });
    // A truck map does not need to turn or tilt: no accidental rotation on the trackpad or with two fingers.
    map.dragRotate.disable();
    map.keyboard.disableRotation();
    map.touchZoomRotate.disableRotation();
    map.touchPitch.disable();
    map.scrollZoom.setWheelZoomRate(1 / 320);
    map.scrollZoom.setZoomRate(1 / 90);
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.once('load', () => map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
    mapRef.current = map;
    flowRef.current = new FlowOverlay(map);

    map.on('style.load', () => { styleOk.current = true; setReady((n) => n + 1); });

    // alternative routes: highlight, pick on click (handlers live on the map, layers come and go with the style)
    let hovered: number | null = null;
    map.on('mousemove', 'alt-line', (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const id = e.features?.[0]?.id as number | undefined;
      if (id === undefined || id === hovered) return;
      if (hovered !== null) map.setFeatureState({ source: 'route-alts', id: hovered }, { hover: false });
      hovered = id;
      map.setFeatureState({ source: 'route-alts', id }, { hover: true });
    });
    map.on('mouseleave', 'alt-line', () => {
      map.getCanvas().style.cursor = '';
      if (hovered !== null && map.getSource('route-alts')) map.setFeatureState({ source: 'route-alts', id: hovered }, { hover: false });
      hovered = null;
    });
    map.on('click', 'alt-line', (e) => { const i = e.features?.[0]?.properties?.i; if (typeof i === 'number') setSel(i); });

    // keep the night side moving with the real sun
    const nightTimer = window.setInterval(() => {
      if (Number.isFinite(AT)) return;
      (map.getSource('night') as RasterTileSource | undefined)?.setTiles([nightUrl()]);
    }, 120_000);

    map.on('click', async (e) => {
      const { start: st, stops: ss } = ptsRef.current;
      const empty = ss.find((x) => !x.place);
      if (st && !empty) return;
      const p = await reversePlace(e.lngLat.lat, e.lngLat.lng);
      if (!p) { flash(tRef.current.usOnly); return; }
      if (!ptsRef.current.start) setStart(p);
      else if (empty) setStopPlace(empty.id, p);
    });

    fetch(STATES_URL).then((r) => r.json()).then((gj) => {
      statesGj.current = gj;
      setReady((n) => n + 1);
    }).catch(() => { /* map still works without the outline */ });

    return () => {
      window.clearInterval(nightTimer);
      flowRef.current?.destroy(); flowRef.current = null;
      Object.values(groups).forEach((g) => g.clear());
      map.remove(); mapRef.current = null;
      stopMarkers.current = []; lastFit.current = '';
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- theme: swap the base style; our own layers come back on style.load ----
  const firstTheme = useRef(true);
  useEffect(() => {
    store.set('map.theme', theme);
    if (firstTheme.current) { firstTheme.current = false; return; }
    styleOk.current = false;
    mapRef.current?.setStyle(baseStyle(theme), { diff: false });
  }, [theme]);

  // ---- our layers on top of the base style: US outline, state names, traffic, routes ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleOk.current) return;
    const gj = statesGj.current;
    const below = map.getLayer('alt-casing') ? 'alt-casing' : undefined;
    if (gj && !map.getSource('states')) {
      // Dim the world outside the USA a little, so the eye stays on the lower 48.
      const holes: number[][][] = [];
      for (const f of gj.features) {
        const g = f.geometry;
        const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
        for (const poly of polys) holes.push(poly[0] as number[][]);
      }
      map.addSource('outside', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]], ...holes] } } });
      map.addLayer({ id: 'outside', type: 'fill', source: 'outside', paint: { 'fill-color': theme === 'dark' ? '#02040a' : '#e9edf2', 'fill-opacity': theme === 'dark' ? 0.82 : 0.78 } }, below);
      map.addSource('states', { type: 'geojson', data: gj });
      map.addLayer({ id: 'state-lines', type: 'line', source: 'states', paint: { 'line-color': theme === 'dark' ? 'rgba(255,255,255,.35)' : 'rgba(40,50,70,.35)', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 7, 1.4] } }, below);
    }
    if (map.getSource('route-main')) return;
    if (TOMTOM_KEY) {
      map.addSource('traffic', { type: 'raster', tiles: [`https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${TOMTOM_KEY}`], tileSize: 256, attribution: 'Traffic &copy; TomTom' });
      map.addLayer({ id: 'traffic', type: 'raster', source: 'traffic', layout: { visibility: traffic ? 'visible' : 'none' }, paint: { 'raster-opacity': 0.9 } });
    }
    // routes: alternatives under the main one
    map.addSource('route-alts', { type: 'geojson', data: EMPTY });
    map.addSource('route-main', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'alt-casing', type: 'line', source: 'route-alts', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0b1a2e', 'line-width': 9, 'line-opacity': 0.5 } });
    map.addLayer({ id: 'alt-line', type: 'line', source: 'route-alts', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#c3d1e3', '#8fa3bd'], 'line-width': 6, 'line-opacity': 0.95 } });
    map.addLayer({ id: 'main-casing', type: 'line', source: 'route-main', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0a3d91', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 7, 10, 12] } });
    map.addLayer({ id: 'main-line', type: 'line', source: 'route-main', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#3b8bff', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 4, 10, 8] } });
    // rush-hour stretches the truck actually hits (orange over the blue route)
    map.addSource('rush', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'rush-glow', type: 'line', source: 'rush', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ff8a00', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 9, 10, 16], 'line-opacity': 0.35, 'line-blur': 4 } });
    map.addLayer({ id: 'rush-line', type: 'line', source: 'rush', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffa31a', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 4, 10, 8] } });
    // state names: codes when far, full names closer, gone once the city labels take over
    map.addSource('state-names', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: STATE_LABELS.map(([code, name, lat, lon]) => ({ type: 'Feature', properties: { code, name: name.toUpperCase(), small: SMALL_STATES.has(code) }, geometry: { type: 'Point', coordinates: [lon, lat] } })) },
    });
    map.addLayer({
      id: 'state-names', type: 'symbol', source: 'state-names', maxzoom: theme === 'dark' ? 5.9 : 6.6,
      layout: {
        'text-field': ['step', ['zoom'], ['get', 'code'], 4.1, ['case', ['get', 'small'], ['get', 'code'], ['get', 'name']]],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 2.5, 10, 4, 12, 6, 14],
        'text-letter-spacing': 0.12, 'text-allow-overlap': true,
      },
      paint: {
        'text-color': theme === 'dark' ? 'rgba(244,247,252,.92)' : 'rgba(30,40,55,.85)',
        'text-halo-color': theme === 'dark' ? 'rgba(5,8,14,.9)' : 'rgba(255,255,255,.95)',
        'text-halo-width': 1.6, 'text-halo-blur': 0.4,
        'text-opacity': theme === 'dark' ? ['interpolate', ['linear'], ['zoom'], 5.2, 1, 5.9, 0] : ['interpolate', ['linear'], ['zoom'], 6, 1, 6.6, 0],
      },
    });
    if (theme === 'dark') {
      map.addSource('hubs', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: HUB_CITIES.map(([name, lat, lon]) => ({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [lon, lat] } })) },
      });
      map.addLayer({
        id: 'hubs', type: 'symbol', source: 'hubs', minzoom: 2.6, maxzoom: 5.6,
        layout: {
          'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 5, 12],
          'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 0.55, 'text-padding': 4,
        },
        paint: {
          'text-color': 'rgba(255,255,255,.9)', 'text-halo-color': 'rgba(5,8,14,.85)', 'text-halo-width': 1.4,
          'text-opacity': ['interpolate', ['linear'], ['zoom'], 2.6, 0, 3.1, 1, 5, 1, 5.6, 0],
        },
      }, 'state-names');
      map.addLayer({
        id: 'hub-dots', type: 'circle', source: 'hubs', minzoom: 2.6, maxzoom: 5.6,
        paint: {
          'circle-radius': 2.6, 'circle-color': '#fff', 'circle-stroke-color': 'rgba(5,8,14,.8)', 'circle-stroke-width': 1,
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 2.6, 0, 3.1, 1, 5, 1, 5.6, 0],
          'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 2.6, 0, 3.1, 1, 5, 1, 5.6, 0],
        },
      }, 'hubs');
    }

    setReady((n) => n + 1); // routes etc. draw into the fresh sources
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- traffic (only with a TomTom key) ----
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer('traffic')) map.setLayoutProperty('traffic', 'visibility', traffic ? 'visible' : 'none');
  }, [traffic, ready]);

  const [toast, setToast] = useState<string | null>(null);
  const toastT = useRef<number>();
  function flash(text: string) { setToast(text); clearTimeout(toastT.current); toastT.current = window.setTimeout(() => setToast(null), 2600); }

  // ---- pins: truck + every stop ----
  useEffect(() => {
    const map = mapRef.current!;
    const g = groups.pins;
    g.clear();
    stopMarkers.current = [];
    const drag = (m: Marker, prev: Place, apply: (p: Place) => void) => m.on('dragend', async () => {
      const ll = m.getLngLat();
      const np = await reversePlace(ll.lat, ll.lng);
      if (!np) { flash(tRef.current.usOnly); m.setLngLat([prev.lon, prev.lat]); return; }
      apply(np);
    });
    if (start) drag(g.add(startEl(), [start.lat, start.lon], { z: 9, draggable: true }), start, setStart);
    const nP = active.filter((x) => x.kind === 'pickup').length;
    const nD = active.length - nP;
    let pIdx = 0, dIdx = 0;
    active.forEach((s, i) => {
      const final = i === active.length - 1;
      const text = s.kind === 'pickup' ? `P${nP > 1 ? ++pIdx : ''}` : `D${nD > 1 ? ++dIdx : ''}`;
      const m = g.add(stopEl(s.kind, text, final), [s.place!.lat, s.place!.lon], { z: 8, anchor: 'bottom', draggable: true });
      drag(m, s.place!, (p) => setStopPlace(s.id, p));
      stopMarkers.current.push(m);
    });
    const placed = [start, ...active.map((x) => x.place)].filter(Boolean) as Place[];
    if (placed.length === 1) map.flyTo({ center: [placed[0].lon, placed[0].lat], zoom: Math.max(map.getZoom(), 6), duration: 1200, padding: fitPad() });
  }, [start, stops]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- fetch routes through all points ----
  const routeKey = JSON.stringify([start && [start.lat, start.lon], ...active.map((s) => [s.place!.lat, s.place!.lon])]);
  useEffect(() => {
    if (!start || !active.length) { setRoutes([]); setErr(null); return; }
    const ac = new AbortController();
    setLoading(true); setErr(null);
    getRoutes([start, ...active.map((s) => s.place!)], ac.signal)
      .then((rs) => { setRoutes(rs); setSel(0); })
      .catch((e) => { if (!ac.signal.aborted) { setRoutes([]); setErr((e as Error).message); } })
      .finally(() => { if (!ac.signal.aborted) setLoading(false); });
    return () => ac.abort();
  }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const route = routes[sel] ?? null;
  /** Miles from the start to each placed stop, scaled so the last one equals the route's miles. */
  const stopMiles = useMemo(() => {
    if (!route) return [];
    let acc = 0;
    return active.map((_, i) => (acc += route.legMiles[i] ?? 0));
  }, [route, stops]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = start && active.length ? [start, ...active.map((s) => s.place!)].map(short).join(' → ') : '';
  const workKey = JSON.stringify(active.map((s) => [s.kind, s.dwellMin]));
  useEffect(() => {
    const work: WorkStop[] = route
      ? active.slice(0, -1).map((s, i) => ({
        atMile: stopMiles[i], minutes: s.dwellMin, kind: s.kind,
        label: `${s.kind === 'pickup' ? t.pickup : t.delivery}: ${short(s.place!)}`,
      }))
      : [];
    onRoute(route, label, work, {
      from: start ? cityState(start) : '', to: active.length ? cityState(active[active.length - 1].place!) : '',
      traffic: route ? trafficZones(route, cumulative(route.coords)) : [],
    });
  }, [route, workKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- draw routes ----
  const altTip = useRef<Popup | null>(null);
  useEffect(() => {
    const map = mapRef.current!;
    const alts = map.getSource('route-alts') as GeoJSONSource | undefined;
    const main = map.getSource('route-main') as GeoJSONSource | undefined;
    if (!alts || !main) return;
    altTip.current?.remove();
    alts.setData({ type: 'FeatureCollection', features: routes.flatMap((r, i) => (i === sel ? [] : [{ ...line(r.coords), id: i, properties: { i } }])) });
    if (!routes.length) { main.setData(EMPTY); flowRef.current?.setRoute([]); return; }
    const r = routes[sel];
    const key = routes.map((x) => x.miles.toFixed(1)).join('|');
    const fresh = key !== lastFit.current;
    flowRef.current?.setRoute(r.coords, fresh ? 1100 : 0);

    // draw the new route in from the truck to the delivery
    let raf = 0;
    if (fresh && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      const t0 = performance.now();
      const n = r.coords.length;
      const stepDraw = () => {
        const k = Math.min(1, (performance.now() - t0) / 1100);
        const e = 1 - (1 - k) ** 3;
        main.setData(line(r.coords.slice(0, Math.max(2, Math.ceil(n * e)))));
        if (k < 1) raf = requestAnimationFrame(stepDraw);
      };
      stepDraw();
    } else main.setData(line(r.coords));

    // alternative: time + miles on hover
    const onMove = (e: maplibregl.MapLayerMouseEvent) => {
      const i = e.features?.[0]?.properties?.i as number | undefined;
      const a = i !== undefined ? routes[i] : undefined;
      if (!a) return;
      altTip.current ??= new Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 12 });
      altTip.current.setLngLat(e.lngLat).setHTML(`${Math.round(a.miles)} mi · ${fmtDur(a.truckMin)}`).addTo(map);
    };
    const onLeave = () => altTip.current?.remove();
    map.on('mousemove', 'alt-line', onMove);
    map.on('mouseleave', 'alt-line', onLeave);

    if (fresh) {
      lastFit.current = key;
      map.fitBounds(boundsOf(r.coords), { padding: fitPad(), duration: 1400, maxZoom: 12 });
    }
    return () => { cancelAnimationFrame(raf); map.off('mousemove', 'alt-line', onMove); map.off('mouseleave', 'alt-line', onLeave); };
  }, [routes, sel, t, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const planOk = !!(plan && route && Math.abs(plan.miles - route.miles) <= 2);
  const cum = useMemo(() => (route ? cumulative(route.coords) : []), [route]);

  // ---- HOS plan on the route: resets, stops, arrival times on the pins ----
  useEffect(() => {
    const g = groups.plan;
    g.clear();
    const map = mapRef.current!;
    const undo: (() => void)[] = [];
    let etaPop: Popup | null = null;
    const rushSrc = map.getSource('rush') as GeoJSONSource | undefined;
    rushSrc?.setData(EMPTY);
    if (planOk && plan && route) {
      const total = cum[cum.length - 1] || 1;
      const slice = (a: number, b: number): LL[] => {
        const pts: LL[] = [pointAtMiles(route, cum, a)];
        route.coords.forEach((c, i) => { const m = (cum[i] / total) * route.miles; if (m > a && m < b) pts.push(c); });
        pts.push(pointAtMiles(route, cum, b));
        return pts;
      };
      const jams = plan.segments.filter((x) => x.type === 'drive' && x.traffic);
      rushSrc?.setData({ type: 'FeatureCollection', features: jams.map((x) => line(slice(x.milesFromStart, x.milesFromStart + x.miles))) });
      const seen = new Set<string>();
      for (const x of jams) {
        if (seen.has(x.traffic!)) continue;
        seen.add(x.traffic!);
        const m = g.add(el(`<div class="rush-chip">🚦 ${x.traffic}</div>`), pointAtMiles(route, cum, x.milesFromStart + x.miles / 2), { z: 4, anchor: 'bottom' });
        g.tip(m, () => `<b>🚦 ${t.rushSeg(x.traffic!)}</b><br>${formatTimeInTz(x.startMs, tz, locale)}–${formatTimeInTz(x.endMs, tz, locale)} ${formatDayInTz(x.startMs, tz, locale)}`, 30);
      }
      for (const s of plan.segments) {
        if (s.type === 'drive' || s.type === 'work') continue;
        const m = g.add(segEl(s.type), pointAtMiles(route, cum, s.milesFromStart), { z: s.type === 'stop' ? 2 : 5 });
        g.tip(m, () => `<b>${t.seg[s.type]}</b><br>${formatTimeInTz(s.startMs, tz, locale)} ${formatDayInTz(s.startMs, tz, locale)} · ${Math.round(s.milesFromStart)} mi`, 14);
      }
      plan.arrivals.forEach((a, i) => {
        const m = stopMarkers.current[i];
        if (!m) return;
        const at = () => { const p = m.getLngLat(); return [p.lng, p.lat] as [number, number]; };
        if (a.final) {
          etaPop = new Popup({ closeButton: false, closeOnClick: false, className: 'map-tip eta-tip', offset: 46 })
            .setLngLat(at()).setHTML(`ETA ${formatInTz(a.arriveMs, tz, locale)}`).addTo(map);
        } else {
          undo.push(hoverTip(map, m.getElement(), at, () => `<b>${a.label ?? ''}</b><br>${t.arrive} ${formatInTz(a.arriveMs, tz, locale)}<br>${t.depart} ${formatInTz(a.departMs!, tz, locale)}`, 44));
        }
      });
    }
    return () => { undo.forEach((f) => f()); (etaPop as Popup | null)?.remove(); };
  }, [plan, route, tz, t, locale, planOk, cum, start, stops]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- truck stops around every reset / restart ----
  const restPoints = useMemo(() => {
    if (!planOk || !plan || !route) return [];
    return plan.segments.filter((s) => s.type === 'reset' || s.type === 'restart')
      .map((s) => ({ seg: s, at: pointAtMiles(route, cum, s.milesFromStart) }));
  }, [plan, route, planOk, cum]);
  const restKey = restPoints.map((p) => p.at.map((x) => x.toFixed(3)).join(',')).join('|');
  useEffect(() => {
    const g = groups.ts;
    g.clear();
    if (!restPoints.length) { setTruckStops({ state: 'idle', list: [] }); return; }
    const ac = new AbortController();
    setTruckStops({ state: 'loading', list: [] });
    findTruckStops(restPoints.map((p) => ({ lat: p.at[0], lon: p.at[1] })), 4, ac.signal)
      .then((list) => {
        setTruckStops({ state: 'ok', list });
        for (const s of list) {
          const m = g.add(tsEl(s), [s.lat, s.lon], { z: 3 });
          g.tip(m, () => `<b>${s.name}</b>${s.brand && s.brand !== s.name ? `<br>${s.brand}` : ''}<br>${tRef.current.miAway(Math.round(s.dist))}`, 14);
        }
      })
      .catch(() => { if (!ac.signal.aborted) setTruckStops({ state: 'fail', list: [] }); });
    return () => ac.abort();
  }, [restKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- weather along the route, at the hour the truck gets there ----
  const etaKey = planOk && plan ? Math.round(plan.etaMs / 600_000) : 0;
  useEffect(() => {
    const g = groups.wx;
    g.clear();
    if (!route) { setWx({ state: 'idle', points: [], alerts: [], beyond: false }); return; }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      const step = Math.max(90, route.miles / 16);
      const miles: number[] = [];
      for (let m = 0; m < route.miles - step / 3; m += step) miles.push(m);
      miles.push(route.miles);
      const t0 = Date.now();
      const samples = miles.map((mile) => {
        const [lat, lon] = pointAtMiles(route, cum, mile);
        const atMs = planOk && plan ? timeAtMile(plan.segments, mile, plan.etaMs) : t0 + (mile / TRUCK_MPH) * 3_600_000;
        return { lat, lon, mile, atMs };
      });
      setWx((w) => ({ ...w, state: 'loading' }));
      const alertPts = samples.filter((_, i) => i % 2 === 0 || i === samples.length - 1).slice(0, 10);
      Promise.all([fetchRouteWeather(samples, ac.signal), fetchAlerts(alertPts, ac.signal)])
        .then(([points, alerts]) => {
          setWx({ state: 'ok', points, alerts, beyond: points.length < samples.length });
          // About 8 chips on the map so they do not pile up; every hazard is always shown.
          const every = Math.max(1, Math.ceil(points.length / 8));
          for (const [i, p] of points.entries()) {
            if (!p.hazard && i % every !== 0 && i !== points.length - 1) continue;
            const m = g.add(wxEl(p), [p.lat, p.lon], { z: p.hazard ? 2 : 1, anchor: 'bottom' });
            g.tip(m, () => `<b>${iconFor(p)} ${tRef.current.wx[p.kind]}</b> · ${p.tempF}°F · ${p.windMph} mph<br>${formatInTz(p.atMs, tz, locale)} · ${Math.round(p.mile)} mi`, 30);
          }
        })
        .catch(() => { if (!ac.signal.aborted) setWx({ state: 'fail', points: [], alerts: [], beyond: false }); });
    }, 500);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [route, etaKey, tz, locale]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- route said by voice: find both places (Russian names come declined: try a few spellings) ----
  useEffect(() => {
    if (!voiceRoute) return;
    const ac = new AbortController();
    const find = async (name: string) => {
      // the map search knows only Latin names: Russian ones are translated first
      for (const v of [...new Set([placeToEnglish(name), ...nameVariants(name)])]) {
        const r = await searchPlaces(v, ac.signal).catch(() => [] as Place[]);
        if (r.length) return r[0];
      }
      return null;
    };
    setLoading(true);
    Promise.all([find(voiceRoute.from), find(voiceRoute.to)]).then(([a, b]) => {
      if (ac.signal.aborted) return;
      setLoading(false);
      if (!a || !b) { flash(tRef.current.voiceNotFound(!a ? voiceRoute.from : voiceRoute.to)); return; }
      setStart(a);
      setStops([{ id: newStopId(), place: b, kind: 'delivery', dwellMin: 0 }]);
    });
    return () => ac.abort();
  }, [voiceRoute?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  function reverse() {
    const placed = [start, ...stops.map((s) => s.place)];
    const rev = [...placed].reverse();
    setStart(rev[0]);
    setStops(stops.map((s, i) => ({ ...s, place: rev[i + 1] })));
  }
  function addStop() {
    setStops((xs) => [...xs.slice(0, -1), { id: newStopId(), place: null, kind: 'pickup', dwellMin: 120 }, xs[xs.length - 1]]);
  }
  function removeStop(id: string) { setStops((xs) => (xs.length > 1 ? xs.filter((x) => x.id !== id) : xs)); }
  function patchStop(id: string, patch: Partial<RouteStop>) { setStops((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x))); }
  function clearAll() {
    setStart(null);
    setStops([{ id: newStopId(), place: null, kind: 'delivery', dwellMin: 0 }]);
    mapRef.current?.fitBounds(LOWER48, { padding: fitPad(), duration: 1200 });
  }
  function recenter() {
    const map = mapRef.current!;
    if (route) map.fitBounds(boundsOf(route.coords), { padding: fitPad(), duration: 1200 });
    else map.fitBounds(LOWER48, { padding: fitPad(), duration: 1200 });
  }
  async function copyLink() {
    const url = routeLink({ start, stops });
    try { await navigator.clipboard.writeText(url); flash(t.linkCopied); } catch { window.prompt(t.copyLink, url); }
  }
  /** Fly to a spot (and anything around it) in the part of the map the card does not cover. */
  const flyTo = (lat: number, lon: number, extra: LL[] = []) => {
    const d = 0.11; // ~12 km around the spot
    const b = boundsOf([[lat - d, lon - d], [lat + d, lon + d], ...extra]);
    mapRef.current?.fitBounds(b, { padding: fitPad(), maxZoom: 12, duration: 1300 });
  };

  const arrive = route ? now + route.truckMin * 60_000 : 0;
  const hazards = wx.points.filter((p) => p.hazard);

  return (
    <div className="routeMap" data-theme={theme}>
      <div ref={boxRef} className="mapBox" />

      <div className="mapCard" ref={cardRef}>
        <div className="stopsEd">
          <div className="stopRow">
            <span className="kBadge start" title={t.truckNow}><svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: TRUCK_SVG.replace(/<\/?svg[^>]*>/g, '') }} /></span>
            <PlaceInput value={start} placeholder={t.truckNow} onPick={setStart} />
            <button className="iconBtn sm" onClick={reverse} title={t.reverse} aria-label={t.reverse}>
              <svg viewBox="0 0 24 24"><path d="M7 4v14M7 18l-3-3M7 18l3-3M17 20V6M17 6l-3 3M17 6l3 3" /></svg>
            </button>
          </div>
          {stops.map((s, i) => {
            const last = i === stops.length - 1;
            const kindName = s.kind === 'pickup' ? t.pickup : t.delivery;
            return (
              <div className="stopRow" key={s.id}>
                <button className={`kBadge ${last ? 'final' : s.kind}`} title={t.toggleKind} aria-label={t.toggleKind}
                  onClick={() => patchStop(s.id, { kind: s.kind === 'pickup' ? 'delivery' : 'pickup' })}>
                  {s.kind === 'pickup' ? t.pickupShort : t.deliveryShort}
                </button>
                <PlaceInput value={s.place} placeholder={t.stopPh(kindName)} onPick={(p) => setStopPlace(s.id, p)} />
                {!last && (
                  <select className="dwell" value={s.dwellMin} title={t.dwell} aria-label={t.dwell}
                    onChange={(e) => patchStop(s.id, { dwellMin: Number(e.target.value) })}>
                    {DWELL_OPTIONS.map((m) => <option key={m} value={m}>{m === 0 ? '0' : fmtDur(m)}</option>)}
                  </select>
                )}
                {stops.length > 1 && (
                  <button className="iconBtn sm ghostX" onClick={() => removeStop(s.id)} title={t.removeStop} aria-label={t.removeStop}>
                    <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                )}
              </div>
            );
          })}
          <button className="linkBtn addStop" onClick={addStop}>{t.addStop}</button>
        </div>

        {loading && <div className="mapStatus"><span className="spin" />{t.building}</div>}
        {err && <div className="mapStatus bad">{t.error}: {err}</div>}
        {!start && !active.length && !loading && <div className="mapStatus">{t.typeOrClick}</div>}

        {route && !loading && (
          <div className="routeSum">
            <div className="rsMain">
              <b>{fmtDur(route.truckMin)}</b>
              <span>{Math.round(route.miles).toLocaleString('en-US')} mi</span>
            </div>
            <div className="small">{t.pureDriving(TRUCK_MPH)}{route.via && t.via(route.via)}</div>
            {!planOk && <div className="small">{t.noHos(formatInTz(arrive, tz, locale))}</div>}
            {routes.length > 1 && (
              <div className="alts">
                {routes.map((r, i) => (
                  <button key={i} className={i === sel ? 'on' : ''} onClick={() => setSel(i)}>
                    <b>{fmtDur(r.truckMin)}</b><span>{Math.round(r.miles)} mi{r.via && ` · ${r.via.split(',')[0]}`}</span>
                  </button>
                ))}
              </div>
            )}

            {planOk && plan ? (
              <>
                {plan.arrivals.length > 1 && (
                  <div className="arrList">
                    {plan.arrivals.map((a, i) => (
                      <div key={i} className={`arr ${a.final ? 'final' : a.kind}`}>
                        <i>{a.final ? 'ETA' : a.kind === 'pickup' ? t.pickupShort : t.deliveryShort}</i>
                        <div>
                          <b>{a.final ? short(active[active.length - 1].place!) : (a.label ?? '').replace(/^[^:]*:\s*/, '')}</b>
                          <span>{a.final ? formatInTz(a.arriveMs, tz, locale) : `${t.arrive} ${formatInTz(a.arriveMs, tz, locale)} · ${t.depart} ${formatTimeInTz(a.departMs!, tz, locale)}`}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="rsNote legend">
                  <span><i className="lg reset" />{t.legendReset}</span><span><i className="lg restart" />{t.legendRestart}</span><span><i className="lg stop" />{t.legendStop}</span>
                  {plan.arrivals.length <= 1 && <span className="eta">ETA {formatInTz(plan.etaMs, tz, locale)}</span>}
                </div>
              </>
            ) : (
              <div className="rsNote">{t.milesFilled}</div>
            )}

            {restPoints.length > 0 && (
              <details className="sect" open>
                <summary>⛽ {t.resetStops}</summary>
                {truckStops.state === 'loading' && <div className="mapStatus"><span className="spin" />{t.lookingStops}</div>}
                {truckStops.state === 'fail' && <div className="mapStatus bad">{t.stopsFailed}</div>}
                {restPoints.map((rp, i) => {
                  const list = truckStops.list.filter((s) => s.near === i);
                  return (
                    <div key={i} className="restBlock">
                      <div className="restHead" onClick={() => flyTo(rp.at[0], rp.at[1], list.map((s) => [s.lat, s.lon]))}>
                        <i className={`lg ${rp.seg.type}`} />
                        {t.resetAt(t.seg[rp.seg.type], `${formatTimeInTz(rp.seg.startMs, tz, locale)} ${formatDayInTz(rp.seg.startMs, tz, locale)}`, Math.round(rp.seg.milesFromStart))}
                      </div>
                      {truckStops.state === 'ok' && !list.length && <div className="small">{t.noStops}</div>}
                      {list.map((s) => (
                        <button key={s.id} className="tsItem" onClick={() => flyTo(s.lat, s.lon)}>
                          <span className={`ts-dot ${brandKey(s)}`} />
                          <b>{s.name}</b><span>{t.miAway(Math.round(s.dist))}</span>
                        </button>
                      ))}
                    </div>
                  );
                })}
              </details>
            )}

            <details className="sect">
              <summary>
                🌦 {t.weather}
                {wx.state === 'ok' && (hazards.length + wx.alerts.length > 0
                  ? <em className="bad"> · {t.hazards(hazards.length + wx.alerts.length)}</em>
                  : <em className="good"> · OK</em>)}
              </summary>
              {wx.state === 'loading' && <div className="mapStatus"><span className="spin" />{t.weatherLoading}</div>}
              {wx.state === 'fail' && <div className="mapStatus bad">{t.weatherFailed}</div>}
              {wx.state === 'ok' && !hazards.length && !wx.alerts.length && <div className="small good">{t.weatherOk}</div>}
              {hazards.map((p, i) => (
                <button key={i} className="wxItem" onClick={() => flyTo(p.lat, p.lon)}>
                  <span>{iconFor(p)}</span>
                  <div><b>{t.wx[p.kind]} · {p.tempF}°F · {p.windMph} mph</b><span>{formatInTz(p.atMs, tz, locale)} · {Math.round(p.mile)} mi</span></div>
                </button>
              ))}
              {wx.alerts.length > 0 && <div className="small sectSub">{t.nwsAlerts}</div>}
              {wx.alerts.slice(0, 4).map((a) => (
                <div key={a.id} className={`alertItem ${a.severity.toLowerCase()}`}>
                  <b>⚠ {a.event}</b><span>{a.area}{a.endsMs ? ` · ${t.until(formatInTz(a.endsMs, tz, locale))}` : ''}</span>
                </div>
              ))}
              {wx.alerts.length > 4 && <div className="small">+{wx.alerts.length - 4}</div>}
              {(hazards.length > 0 || wx.alerts.length > 0) && <div className="small">{t.mayDelay}</div>}
              {wx.beyond && <div className="small">{t.weatherBeyond}</div>}
            </details>

            <div className="cardActions">
              <button className="linkBtn" onClick={copyLink}>🔗 {t.copyLink}</button>
              <button className="linkBtn" onClick={clearAll}>{t.clearRoute}</button>
            </div>
          </div>
        )}
      </div>

      <div className="mapTools">
        <button className="iconBtn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title={t.themeTitle} aria-label={t.themeTitle}>
          {theme === 'dark'
            ? <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
            : <svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z" /></svg>}
        </button>
        <button className="iconBtn" onClick={recenter} title={t.fitTitle} aria-label={t.fitTitle}>
          <svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
        </button>
        {TOMTOM_KEY && (
          <button className={`iconBtn ${traffic ? 'on' : ''}`} onClick={() => setTraffic(!traffic)} title={t.traffic} aria-label={t.traffic}>
            <svg viewBox="0 0 24 24"><rect x="8" y="2" width="8" height="20" rx="3" /><circle cx="12" cy="7" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="12" cy="17" r="1.6" /></svg>
          </button>
        )}
      </div>

      {toast && <div className="mapToast">{toast}</div>}
    </div>
  );
}

function maskColor(t: Theme) { return t === 'dark' ? '#0b0e12' : '#e9edf2'; }

function PlaceInput({ value, placeholder, onPick }: { value: Place | null; placeholder: string; onPick: (p: Place | null) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(value?.label ?? '');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Place[]>([]);
  const [hi, setHi] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const typed = useRef(false);
  const coord = useMemo(() => parseCoords(text), [text]);

  useEffect(() => { setText(value ? value.label + (value.sub ? `, ${value.sub.split(',')[0]}` : '') : ''); }, [value]);

  useEffect(() => {
    if (!typed.current) return;
    setNote(null);
    const q = text.trim();
    if (coord) { // coordinates: no address search, offer the exact point
      setItems(coord.inUS ? [{ label: fmtCoords(coord.lat, coord.lon), sub: t.coords, lat: coord.lat, lon: coord.lon, coords: true }] : []);
      if (!coord.inUS) setNote(t.coordsOutside);
      setHi(0); setOpen(true);
      return;
    }
    if (q.length < 2) { setItems([]); return; }
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      setBusy(true);
      searchPlaces(q, ac.signal)
        .then((r) => { setItems(r); setHi(0); setOpen(true); })
        .catch(() => { /* aborted or offline */ })
        .finally(() => setBusy(false));
    }, 260);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [text, coord?.lat, coord?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  async function pick(p: Place) {
    typed.current = false;
    setOpen(false);
    if (!p.coords) { onPick(p); setItems([]); return; }
    // Exact point from coordinates: keep it, but name it after the nearest place.
    setBusy(true); setNote(t.coordsLooking); setOpen(true);
    const near = await reversePlace(p.lat, p.lon);
    setBusy(false);
    if (!near) { typed.current = true; setNote(t.coordsOutside); setItems([]); return; }
    setNote(null); setOpen(false); setItems([]);
    onPick({ label: `${near.label} (${fmtCoords(p.lat, p.lon)})`, sub: '', lat: p.lat, lon: p.lon });
  }

  return (
    <div className="placeInput">
      <input
        value={text} placeholder={placeholder} autoComplete="off" spellCheck={false}
        onChange={(e) => { typed.current = true; setText(e.target.value); if (!e.target.value) onPick(null); }}
        onFocus={(e) => { e.target.select(); if (items.length || note) setOpen(true); }}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || !items.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(items.length - 1, h + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          if (e.key === 'Enter') { e.preventDefault(); void pick(items[hi]); }
          if (e.key === 'Escape') setOpen(false);
        }}
      />
      {busy && <span className="spin in" />}
      {open && (items.length > 0 || note) && (
        <ul className="sugg">
          {note && <li className="noteItem">{note}</li>}
          {items.map((p, i) => (
            <li key={i} className={`${i === hi ? 'hi' : ''} ${p.coords ? 'coordItem' : ''}`} onMouseDown={(e) => { e.preventDefault(); void pick(p); }} onMouseEnter={() => setHi(i)}>
              {p.coords
                ? <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /><circle cx="12" cy="12" r="1.5" /></svg>
                : <svg viewBox="0 0 24 24"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.4" /></svg>}
              <div><b>{p.label}</b><span>{p.sub}</span></div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
