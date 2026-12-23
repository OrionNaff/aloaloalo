import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeEta, formatHHMM, formatInTz, formatTimeInTz, formatDayInTz, parseHHMM,
  NORMAL_STOPS, SPEED_PROFILES, TIMEZONES, type EtaResult, type Mode, type TrafficZone, type WorkStop,
} from '@hos/engine';
import { loadSaved, newId, persistSaved, type SavedEta } from './saved';
import { RouteMap, type MapPlan } from './RouteMap';
import { BrokerSheet } from './Broker';
import { VoiceInput } from './Voice';
import type { VoiceResult } from './voiceParse';
import { RestPicker, StatusPicker, type DriverStatus } from './DriverStatus';
import { TRUCK_MPH, type Route } from './geo';
import { DICTS, I18nCtx, initialLang, LANGS, LOCALE, useI18n, type I18n, type Lang } from './i18n';

type FieldKey = 'miles' | 'drive' | 'cycle';
type Tab = 'calc' | 'saved';
const EMPTY: Record<FieldKey, string> = { miles: '', drive: '', cycle: '' };

const ls = {
  get: (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

interface Calc {
  r: EtaResult;
  startMs: number;
  snap: { miles: number; drive: string; cycle: string; mode: Mode };
  resting: boolean;
}

export function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const i18n = useMemo<I18n>(() => ({ lang, t: DICTS[lang], locale: LOCALE[lang] }), [lang]);
  useEffect(() => { document.documentElement.lang = lang; ls.set('lang', lang); }, [lang]);
  return (
    <I18nCtx.Provider value={i18n}>
      <Main lang={lang} setLang={setLang} />
      <Welcome />
    </I18nCtx.Provider>
  );
}

function Main({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(Date.now());
  const [tzId, setTzId] = useState(ls.get('tz', 'pt'));
  const [tab, setTab] = useState<Tab>('calc');
  const [vals, setVals] = useState<Record<FieldKey, string>>(EMPTY);
  const [mode, setMode] = useState<Mode>('normal');
  const [speed, setSpeed] = useState('');
  const [stopEvery, setStopEvery] = useState(String(NORMAL_STOPS.everyDriveMin / 60));
  const [stopMin, setStopMin] = useState(String(NORMAL_STOPS.durationMin));
  const [msg, setMsg] = useState<string | null>(null);
  const [calc, setCalc] = useState<Calc | null>(null);
  const [saved, setSaved] = useState<SavedEta[]>(loadSaved);
  const [sheet, setSheet] = useState(false);
  const [toast, setToast] = useState<{ text: string; open?: boolean } | null>(null);
  const [fabAnim, setFabAnim] = useState<'' | 'shake' | 'saved'>('');
  const toastTimer = useRef<number>();
  const [routeLabel, setRouteLabel] = useState('');
  const [milesFlash, setMilesFlash] = useState(0);
  const [work, setWork] = useState<WorkStop[]>([]);
  const [places, setPlaces] = useState({ from: '', to: '' });
  const [broker, setBroker] = useState(false);
  const [zones, setZones] = useState<TrafficZone[]>([]);
  const [voiceRoute, setVoiceRoute] = useState<{ from: string; to: string; n: number } | null>(null);
  /** Voice / typed phrase: fill the status, hours and (through the map) the route. */
  function onVoice(r: VoiceResult) {
    const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    if (r.status) { setStatusRaw(r.status); ls.set('status', r.status); }
    if (r.restMin !== undefined) setRestMin(Math.min(r.restMin, r.status === 'sleeper' ? 600 : 34 * 60));
    setVals((p) => ({
      ...p,
      ...(r.driveMin !== undefined ? { drive: hm(r.driveMin) } : {}),
      ...(r.cycleMin !== undefined ? { cycle: hm(r.cycleMin) } : {}),
      ...(r.miles !== undefined && !(r.from && r.to) ? { miles: String(r.miles) } : {}),
    }));
    if (r.miles !== undefined && !(r.from && r.to)) setRouteLabel('');
    if (r.from && r.to) setVoiceRoute((v) => ({ from: r.from!, to: r.to!, n: (v?.n ?? 0) + 1 }));
    setCalc(null); setMsg(null);
  }
  const [rush, setRushRaw] = useState(() => ls.get('rush', '1') === '1');
  const setRush = (v: boolean) => { setRushRaw(v); ls.set('rush', v ? '1' : '0'); setCalc(null); };
  const [status, setStatusRaw] = useState<DriverStatus>(() => (ls.get('status', 'drive') as DriverStatus));
  const [restMin, setRestMin] = useState(0);
  const setStatus = (s: DriverStatus) => { setStatusRaw(s); ls.set('status', s); setCalc(null); setMsg(null); };

  /** Map picked a route: its miles go straight into the calculation, truck speed 55 mph. */
  const onRoute = useCallback((r: Route | null, label: string, w: WorkStop[], pl: { from: string; to: string; traffic: TrafficZone[] }) => {
    setWork(w);
    setPlaces({ from: pl.from, to: pl.to });
    setZones(pl.traffic);
    if (!r) { setRouteLabel(''); return; }
    setVals((p) => ({ ...p, miles: String(Math.round(r.miles)) }));
    setSpeed((s) => (s.trim() === '' ? String(TRUCK_MPH) : s));
    setCalc(null);
    setRouteLabel(label);
    setMilesFlash((n) => n + 1);
  }, []);

  const tz = TIMEZONES.find((z) => z.id === tzId) ?? TIMEZONES[0];

  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(i); }, []);

  const showToast = (text: string, open = false) => {
    setToast({ text, open });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  };

  const pickTz = (id: string) => { setTzId(id); ls.set('tz', id); };

  /** "Refresh": time now + wipe every input and the result. */
  function refresh() {
    setNow(Date.now());
    setVals(EMPTY);
    setRestMin(0);
    setSpeed('');
    setCalc(null);
    setMsg(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const set = (k: FieldKey, v: string) => {
    setVals((p) => ({ ...p, [k]: v }));
    if (k === 'miles') setRouteLabel(''); // typed by hand: no longer the map route
  };

  const parsed = useMemo(() => ({
    miles: vals.miles.trim() === '' ? NaN : Number(vals.miles.replace(',', '.')),
    // Empty Drive = 0: the driver is in the sleeper / out of drive hours.
    drive: vals.drive.trim() === '' ? 0 : parseHHMM(vals.drive),
    // Empty Cycle = a full 70h.
    cycle: vals.cycle.trim() === '' ? 70 * 60 : parseHHMM(vals.cycle),
  }), [vals]);

  function calculate() {
    const errors: string[] = [];
    if (!(parsed.miles >= 0)) errors.push(t.milesField);
    if (status === 'drive' && parsed.drive === null) errors.push('Drive');
    if (parsed.cycle === null) errors.push('Cycle');
    const ts = Date.now();
    setNow(ts);
    if (errors.length) { setMsg(t.fill(errors.join(', '))); return; }
    const sp = speed.trim() === '' ? undefined : Number(speed.replace(',', '.'));
    try {
      const r = computeEta({
        startMs: ts, milesRemaining: parsed.miles, mode, speedMph: sp,
        // Driving: Shift is not asked; it is taken as at least 3h longer than Drive (max 14h).
        // Sleeper / Off Duty: the engine finishes the reset that is under way, then starts fresh.
        clocks: status === 'drive'
          ? { driveMin: parsed.drive!, shiftMin: Math.min(14 * 60, parsed.drive! + 180), cycleMin: parsed.cycle! }
          : { driveMin: 0, shiftMin: 0, cycleMin: parsed.cycle! },
        restingMin: status === 'drive' ? undefined : restMin,
        stops: { everyDriveMin: Number(stopEvery) * 60 || undefined, durationMin: Number(stopMin) || undefined },
        // Loading / unloading belongs only to the map route the miles came from.
        work: routeLabel ? work : [],
        // Rush hour in the big metros on the map route (local time of each city).
        traffic: rush && routeLabel ? zones : [],
      });
      setCalc({ r, startMs: ts, resting: status !== 'drive', snap: { miles: parsed.miles, drive: status === 'drive' ? vals.drive.trim() || '0:00' : `${status === 'sleeper' ? 'SB' : 'OFF'} ${Math.floor(restMin / 60)}:${String(restMin % 60).padStart(2, '0')}`, cycle: vals.cycle.trim() || '70:00', mode } });
      setMsg(null);
      setTimeout(() => document.getElementById('result')?.scrollIntoView({ behavior: 'smooth' }), 50);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  function onFab() {
    if (!calc) {
      setFabAnim('shake');
      window.setTimeout(() => setFabAnim(''), 500);
      showToast(t.calcFirst);
      return;
    }
    setSheet(true);
  }

  function saveToOrder(order: string) {
    if (!calc) return;
    const { r, snap } = calc;
    const entry: SavedEta = {
      id: newId(), order: order.trim(), savedAtMs: Date.now(), etaMs: r.etaMs,
      resumeAtMs: r.resumeAtMs, needsRest: r.needsRest, needsRestart: r.needsRestart,
      mode: snap.mode, speedMph: r.speedMph, miles: snap.miles,
      drive: snap.drive, shift: '', cycle: snap.cycle,
      totalMin: r.totalMin, drivingMin: r.drivingMin,
    };
    const next = [entry, ...saved];
    setSaved(next); persistSaved(next);
    setSheet(false);
    setFabAnim('saved');
    window.setTimeout(() => setFabAnim(''), 1800);
    showToast(t.savedTo(entry.order), true);
  }

  function removeSaved(id: string) {
    const next = saved.filter((s) => s.id !== id);
    setSaved(next); persistSaved(next);
  }

  const recentOrders = useMemo(() => {
    const seen = new Set<string>(); const out: string[] = [];
    for (const s of [...saved].sort((a, b) => b.savedAtMs - a.savedAtMs)) {
      const k = s.order.toUpperCase();
      if (!seen.has(k)) { seen.add(k); out.push(s.order); }
      if (out.length >= 6) break;
    }
    return out;
  }, [saved]);

  const field = (k: FieldKey, label: string, ph: string, opts?: { dim?: boolean; hint?: string; num?: boolean }) => (
    <label className={`field ${opts?.dim ? 'dim' : ''}`}>
      <span className="lbl">{label}{opts?.hint && <em>{opts.hint}</em>}</span>
      <input inputMode={opts?.num ? 'decimal' : 'text'} autoComplete="off" placeholder={ph} value={vals[k]}
        onChange={(e) => set(k, e.target.value)} />
    </label>
  );

  const mapPlan = useMemo<MapPlan | null>(
    () => (calc ? { segments: calc.r.segments, etaMs: calc.r.etaMs, miles: calc.snap.miles, arrivals: calc.r.arrivals } : null), [calc]);

  return (
    <div className="shell">
    <div className="app">
      <header>
        <div>
          <div className="small">{tz.label === 'Las Vegas' ? 'Las Vegas' : `Las Vegas ${tz.label}`} · {tz.name}</div>
          <div className="clock">{formatTimeInTz(now, tz.iana, locale)}</div>
          <div className="small">{formatDayInTz(now, tz.iana, locale)}</div>
        </div>
        <div className="headRight">
          <div className="langs" role="group" aria-label="Language">
            {LANGS.map((l) => (
              <button key={l.id} className={l.id === lang ? 'on' : ''} onClick={() => setLang(l.id)}>{l.label}</button>
            ))}
          </div>
          <button className="ghost" onClick={refresh}>{t.refresh}</button>
        </div>
      </header>

      <div className="seg tzbar" role="tablist" aria-label={t.tzAria}>
        {TIMEZONES.map((z) => (
          <button key={z.id} className={z.id === tz.id ? 'on' : ''} onClick={() => pickTz(z.id)}>
            {z.label}<small>{z.name}</small>
          </button>
        ))}
      </div>

      <div className="tabs">
        <button className={tab === 'calc' ? 'on' : ''} onClick={() => setTab('calc')}>{t.tabCalc}</button>
        <button className={tab === 'saved' ? 'on' : ''} onClick={() => setTab('saved')}>
          {t.tabSaved}{saved.length > 0 && <span className="count">{saved.length}</span>}
        </button>
      </div>

      {tab === 'calc' ? (
        <>
          {msg && <div className="note">{msg}</div>}
          <VoiceInput onResult={onVoice} />

          <section className="fieldsRow">
            <div className="grid">
              <div key={milesFlash} className={`milesWrap ${milesFlash ? 'flash' : ''}`}>
                {field('miles', t.milesLeft, '0', { hint: routeLabel ? ` mi · ${routeLabel}` : ' mi', num: true })}
              </div>
            </div>
            <div className={`fabwrap ${calc ? 'ready' : 'idle'}`}>
              <button className={`fab ${fabAnim}`} onClick={onFab} aria-label={t.saveAria}>
                <span className="ring" />
                <img src="/fab.jpg" alt="" draggable={false} />
                <span className="badge">
                  {fabAnim === 'saved'
                    ? <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                    : <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>}
                </span>
              </button>
            </div>
          </section>

          <section className="statusSect">
            <div className="small sectTitle">{t.statusTitle}</div>
            <StatusPicker value={status} onChange={setStatus} />
            <div key={status} className="statusPanel">
              {status === 'drive' ? (
                <div className="row2">
                  {field('drive', t.driveLeft, '0:00', { hint: t.driveEmptyHint })}
                  {field('cycle', t.cycleLeft, '70:00', { hint: t.cycleEmptyHint })}
                </div>
              ) : (
                <>
                  <RestPicker kind={status} minutes={restMin} onChange={(m) => { setRestMin(m); setCalc(null); }}
                    cycleOut={parsed.cycle === 0} tz={tz.iana} now={now} />
                  {field('cycle', t.cycleLeft, '70:00', { hint: t.cycleEmptyHint })}
                </>
              )}
              <div className="small hint">{status === 'drive' ? t.driveHint : t.restHint}</div>
            </div>
          </section>

          <section>
            <div className="seg">
              {(['hurry', 'normal'] as Mode[]).map((m) => (
                <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                  {m === 'hurry' ? 'Hurry' : 'Normal'}<small>{SPEED_PROFILES[m]} mph</small>
                </button>
              ))}
            </div>
            <label className="field">
              <span className="lbl">{t.avgSpeed}<em>{t.avgSpeedHint(SPEED_PROFILES[mode])}</em></span>
              <input inputMode="decimal" placeholder={String(SPEED_PROFILES[mode])} value={speed} onChange={(e) => setSpeed(e.target.value)} />
            </label>
            <button className={`switchRow ${rush ? 'on' : ''}`} onClick={() => setRush(!rush)} role="switch" aria-checked={rush}>
              <span className="swIco">🚦</span>
              <span className="swText"><b>{t.rushToggle}</b><small>{t.rushHint}</small></span>
              <span className="sw"><i /></span>
            </button>
            {mode === 'normal' && (
              <div className="row2">
                <label className="field"><span className="lbl">{t.stopEvery}<em>{t.stopEveryHint}</em></span>
                  <input inputMode="decimal" value={stopEvery} onChange={(e) => setStopEvery(e.target.value)} /></label>
                <label className="field"><span className="lbl">{t.stopLen}<em>{t.min}</em></span>
                  <input inputMode="numeric" value={stopMin} onChange={(e) => setStopMin(e.target.value)} /></label>
              </div>
            )}
          </section>

          {calc && <Result r={calc.r} tz={tz.iana} resting={calc.resting} onBroker={() => setBroker(true)} />}
        </>
      ) : (
        <SavedView saved={saved} tz={tz.iana} onDelete={removeSaved} onCopy={(text) => {
          navigator.clipboard?.writeText(text).then(() => showToast(t.copied), () => showToast(t.copyFailed));
        }} />
      )}

      {tab === 'calc' && <div className="bar"><button className="big primary" onClick={calculate}>{t.calculate}</button></div>}

      {sheet && calc && (
        <SaveSheet
          etaLabel={formatInTz(calc.r.etaMs, tz.iana, locale)}
          recent={recentOrders}
          onSave={saveToOrder}
          onClose={() => setSheet(false)}
        />
      )}

      {broker && calc && (
        <BrokerSheet etaMs={calc.r.etaMs} tzId={tz.id} from={places.from} to={places.to}
          onClose={() => setBroker(false)} onCopied={() => showToast(t.bkCopied)} />
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.open && <button onClick={() => { setTab('saved'); setToast(null); window.scrollTo({ top: 0 }); }}>{t.open}</button>}
        </div>
      )}
    </div>
    <aside className="mapSide">
      <RouteMap tz={tz.iana} plan={mapPlan} onRoute={onRoute} voiceRoute={voiceRoute} />
    </aside>
    </div>
  );
}

/** Note on entry: shown once per browser session (a reload in the same tab does not show it again). */
const NOPE_URL = 'https://cs7.pikabu.ru/post_img/big/2018/02/23/1/15193380341100179320.jpg';

function Welcome() {
  const [open, setOpen] = useState(() => { try { return sessionStorage.getItem('welcomed') !== '1'; } catch { return true; } });
  const [leaving, setLeaving] = useState(false);
  if (!open) return null;
  const close = () => {
    try { sessionStorage.setItem('welcomed', '1'); } catch { /* ignore */ }
    setLeaving(true);
    window.setTimeout(() => setOpen(false), 320);
  };
  return (
    <div className={`welcome ${leaving ? 'out' : ''}`}>
      <div className="welcomeCard" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <img src="/icon-192.png" alt="" className="welcomeIcon" />
        <div className="welcomeText">
          Ребята, особо не делитесь этим сайтом.<br />
          Эта хуйня сделана афтер аурсом для афтер аурсов.
        </div>
        <div className="welcomeBtns">
          <button className="big primary" onClick={close} autoFocus>Договор 🤝</button>
          <button className="big ghost" onClick={() => window.location.assign(NOPE_URL)}>Не, не хочу чото</button>
        </div>
      </div>
    </div>
  );
}

function SaveSheet(p: { etaLabel: string; recent: string[]; onSave: (order: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [order, setOrder] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') p.onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [p]);
  const ok = order.trim().length > 0;
  return (
    <div className="overlay" onClick={p.onClose}>
      <div className="sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="grab" />
        <div className="small">{t.saveThisEta}</div>
        <div className="sheetEta">{p.etaLabel}</div>
        <label className="field">
          <span className="lbl">{t.order}</span>
          <input ref={ref} value={order} autoComplete="off" autoCapitalize="characters" enterKeyHint="done"
            placeholder={t.orderNumber} onChange={(e) => setOrder(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ok) p.onSave(order); }} />
        </label>
        {p.recent.length > 0 && (
          <div className="chips">
            {p.recent.map((o) => <button key={o} className={o === order ? 'on' : ''} onClick={() => setOrder(o)}>{o}</button>)}
          </div>
        )}
        <button className="big primary" disabled={!ok} onClick={() => p.onSave(order)}>{t.save}</button>
      </div>
    </div>
  );
}

function SavedView(p: { saved: SavedEta[]; tz: string; onDelete: (id: string) => void; onCopy: (text: string) => void }) {
  const { t, locale } = useI18n();
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const map = new Map<string, SavedEta[]>();
    const needle = q.trim().toUpperCase();
    for (const s of [...p.saved].sort((a, b) => b.savedAtMs - a.savedAtMs)) {
      const k = s.order.toUpperCase();
      if (needle && !k.includes(needle)) continue;
      const arr = map.get(k);
      if (arr) arr.push(s); else map.set(k, [s]);
    }
    return [...map.values()];
  }, [p.saved, q]);

  if (p.saved.length === 0) {
    const [a, b] = t.emptySaved.split('\n');
    return <div className="empty">{a}<br />{b}</div>;
  }
  return (
    <section className="savedList">
      <label className="field"><span className="lbl">{t.searchOrder}</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.number} autoComplete="off" /></label>
      {groups.length === 0 && <div className="empty">{t.nothingFound}</div>}
      {groups.map((g) => (
        <div className="group" key={g[0].order.toUpperCase()}>
          <div className="gh"><b>{g[0].order}</b><span className="small">{t.etaCount(g.length)}</span></div>
          {g.map((s, i) => (
            <div className={`entry ${i === 0 ? 'latest' : ''}`} key={s.id}>
              <div className="e1">{formatInTz(s.etaMs, p.tz, locale)}</div>
              <div className="small">{t.savedAt(formatInTz(s.savedAtMs, p.tz, locale))}</div>
              <div className="chipsRow">
                <span>{Math.round(s.miles)} mi</span>
                <span>{s.mode === 'hurry' ? 'Hurry' : 'Normal'} · {s.speedMph} mph</span>
                <span>{t.onRoad(formatHHMM(s.drivingMin))}</span>
                {s.needsRest && s.resumeAtMs && (
                  <span className="rest">{t.resumes(s.needsRestart ? t.seg.restart : t.seg.reset, formatTimeInTz(s.resumeAtMs, p.tz, locale))}</span>
                )}
              </div>
              <div className="eActions">
                <button onClick={() => p.onCopy(`${s.order}: ETA ${formatInTz(s.etaMs, p.tz, locale)}`)}>{t.copy}</button>
                <DeleteBtn onConfirm={() => p.onDelete(s.id)} />
              </div>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

function DeleteBtn({ onConfirm }: { onConfirm: () => void }) {
  const { t } = useI18n();
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const x = setTimeout(() => setArmed(false), 3000); return () => clearTimeout(x); }, [armed]);
  return <button className={armed ? 'danger' : ''} onClick={() => (armed ? onConfirm() : setArmed(true))}>{armed ? t.delSure : t.del}</button>;
}

function Result({ r, tz, resting, onBroker }: { r: EtaResult; tz: string; resting: boolean; onBroker: () => void }) {
  const { t, locale } = useI18n();
  // A driver already in the sleeper / off duty first finishes that rest: not a "not enough hours" case.
  const first = r.segments[0];
  const finishing = resting && !!first && first.type !== 'drive' && first.type !== 'stop' && first.type !== 'work' && first.milesFromStart === 0;
  const later = r.segments.filter((x, i) => (x.type === 'reset' || x.type === 'restart') && !(finishing && i === 0));
  return (
    <section id="result" className="result">
      <div className="small">ETA</div>
      <div className="eta">{formatInTz(r.etaMs, tz, locale)}</div>
      <button className="brokerBtn" onClick={onBroker}><span>✉️</span>{t.bkOpen}<i>›</i></button>

      <div className="stats">
        <div><b>{formatHHMM(r.drivingMin)}</b><span>{t.netDriving}</span></div>
        <div><b>{formatHHMM(r.totalMin)}</b><span>{t.totalToArrival}</span></div>
        <div><b>{formatHHMM(r.stopMin)}</b><span>{t.stops}</span></div>
        <div><b>{formatHHMM(r.restMin)}</b><span>{t.resetRestart}</span></div>
      </div>

      {r.arrivals.length > 1 && (
        <div className="arrList big">
          {r.arrivals.map((a, i) => (
            <div key={i} className={`arr ${a.final ? 'final' : a.kind}`}>
              <i>{a.final ? 'ETA' : a.kind === 'pickup' ? t.pickupShort : t.deliveryShort}</i>
              <div>
                <b>{a.final ? t.delivery : a.label}</b>
                <span>{a.final ? formatInTz(a.arriveMs, tz, locale) : `${t.arrive} ${formatInTz(a.arriveMs, tz, locale)} · ${t.depart} ${formatTimeInTz(a.departMs!, tz, locale)}`}</span>
              </div>
            </div>
          ))}
          {r.workMin > 0 && <div className="small">{t.workTotal(formatHHMM(r.workMin))}</div>}
        </div>
      )}

      {r.trafficMin >= 1 && (
        <div className="rushNote">🚦 {t.rushDelay(formatHHMM(Math.round(r.trafficMin)), [...new Set(r.segments.filter((x) => x.traffic).map((x) => x.traffic!))].join(', '))}</div>
      )}
      {finishing && <div className="note">{t.finishingRest(t.seg[first.type as 'reset' | 'restart'], formatInTz(first.endMs, tz, locale))}</div>}
      {later.length ? (
        <div className="alert">
          {t.notEnough} {later.some((x) => x.type === 'restart') ? t.needRestart : t.needReset}<br />
          {t.canResume} <b>{formatInTz(later[0].endMs, tz, locale)}</b><br />
          {t.hoursCover(Math.round(later[0].milesFromStart))}
        </div>
      ) : (
        <div className="ok">{t.enoughHours}</div>
      )}

      <ol className="timeline">
        {r.segments.map((s, i) => (
          <li key={i} className={s.type}>
            <div className="t">{formatTimeInTz(s.startMs, tz, locale)}<small>{formatDayInTz(s.startMs, tz, locale)}</small></div>
            <div className="d">
              <b>{t.seg[s.type]}</b> · {formatHHMM(s.minutes)}
              {s.type === 'drive'
                ? <span>{t.segDrive(Math.round(s.miles), Math.round(s.milesFromStart), Math.round(s.milesFromStart + s.miles))}{s.traffic && <em className="segRush"> · 🚦 {t.rushSeg(s.traffic)}</em>}</span>
                : <span>{t.segAt(Math.round(s.milesFromStart), Math.round(s.milesToGo))}</span>}
            </div>
          </li>
        ))}
      </ol>
      <div className="small">{t.speedUsed(r.speedMph)}</div>
    </section>
  );
}
