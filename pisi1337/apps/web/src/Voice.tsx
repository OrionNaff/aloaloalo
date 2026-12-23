import { useEffect, useRef, useState } from 'react';
import { LOCALE, useI18n } from './i18n';
import { parseVoice, speechCtor, type SR, type VoiceResult } from './voiceParse';

/** Auto-stop after this much silence once something was said; longer while waiting for the first word. */
const SILENCE_MS = 4000;
const FIRST_WORD_MS = 10000;
const MAX_MS = 60000;

const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

/**
 * Speak the load: "Dallas to Atlanta, sleeper 4 hours, cycle 40".
 * Uses the browser's own recognition (Chrome, Edge, Safari). Where there is none, or the mic is
 * blocked, the same phrase can be typed.
 */
export function VoiceInput({ onResult }: { onResult: (r: VoiceResult) => void }) {
  const { t, lang } = useI18n();
  const Ctor = speechCtor();
  const [state, setState] = useState<'idle' | 'listening' | 'done' | 'error'>('idle');
  const [heard, setHeard] = useState('');
  const [chips, setChips] = useState<string[]>([]);
  const [typing, setTyping] = useState(!Ctor);
  const [typed, setTyped] = useState('');
  const recRef = useRef<SR | null>(null);

  useEffect(() => () => { if (sess.current) sess.current.stopped = true; recRef.current?.abort(); window.clearInterval(tick.current); }, []);

  function apply(text: string) {
    const r = parseVoice(text);
    const c: string[] = [];
    if (r.from && r.to) c.push(`🗺 ${r.from} → ${r.to}`);
    if (r.status) c.push(`${r.status === 'sleeper' ? '🛏 ' + t.stSleeper : r.status === 'off' ? '☕ ' + t.stOff : '🚚 ' + t.stDrive}${r.restMin ? ' ' + hm(r.restMin) : ''}`);
    if (r.driveMin !== undefined) c.push(`Drive ${hm(r.driveMin)}`);
    if (r.cycleMin !== undefined) c.push(`Cycle ${hm(r.cycleMin)}`);
    if (r.miles !== undefined && !(r.from && r.to)) c.push(`${r.miles} mi`);
    setChips(c);
    setState(c.length ? 'done' : 'error');
    if (c.length) onResult(r);
  }

  // One listening session can span several recognizer runs: browsers end a run on their own after
  // a short pause, so we quietly start a new one until the user taps stop or stays silent long enough.
  const sess = useRef<{ stopped: boolean; done: string; live: string; t0: number; last: number; heardAny: boolean } | null>(null);
  const tick = useRef(0);
  const [quiet, setQuiet] = useState(0); // 0..1: how close the silence auto-stop is

  function finish() {
    const s = sess.current;
    if (!s || s.stopped) return;
    s.stopped = true;
    window.clearInterval(tick.current);
    setQuiet(0);
    if (recRef.current) recRef.current.stop(); // onend applies the text
    else wrapUp();
  }

  function wrapUp() {
    const s = sess.current;
    sess.current = null;
    window.clearInterval(tick.current);
    setQuiet(0);
    const text = `${s?.done ?? ''} ${s?.live ?? ''}`.replace(/\s+/g, ' ').trim();
    if (text) { setHeard(text); apply(text); } else setState((st) => (st === 'listening' ? 'idle' : st));
  }

  function run() {
    const s = sess.current;
    if (!s || !Ctor) return;
    const rec = new Ctor();
    rec.lang = LOCALE[lang];
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let fin = '', interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) fin += res[0].transcript + ' ';
        else interim += res[0].transcript;
      }
      s.live = fin + interim;
      s.last = Date.now();
      s.heardAny = true;
      setHeard(`${s.done} ${s.live}`.replace(/\s+/g, ' ').trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
        s.stopped = true;
        window.clearInterval(tick.current);
        sess.current = null;
        setState('error');
        setHeard(t.voiceNoMic);
        setTyping(true);
      }
      // 'no-speech' / 'aborted' / 'network' blips: onend decides whether to go on
    };
    rec.onend = () => {
      recRef.current = null;
      if (sess.current !== s) return;
      s.done = `${s.done} ${s.live}`;
      s.live = '';
      if (s.stopped || Date.now() - s.t0 > MAX_MS) { wrapUp(); return; }
      run(); // the browser stopped by itself: keep listening
    };
    recRef.current = rec;
    try { rec.start(); } catch { /* a run is already starting */ }
  }

  function start() {
    if (!Ctor) { setTyping(true); return; }
    if (state === 'listening') { finish(); return; }
    const now = Date.now();
    sess.current = { stopped: false, done: '', live: '', t0: now, last: now, heardAny: false };
    setHeard(''); setChips([]); setState('listening');
    run();
    window.clearInterval(tick.current);
    tick.current = window.setInterval(() => {
      const s2 = sess.current;
      if (!s2 || s2.stopped) return;
      const limit = s2.heardAny ? SILENCE_MS : FIRST_WORD_MS;
      const idle = Date.now() - s2.last;
      setQuiet(Math.min(1, idle / limit));
      if (idle >= limit || Date.now() - s2.t0 > MAX_MS) finish();
    }, 100);
  }

  return (
    <div className={`voice ${state}`}>
      <div className="voiceRow">
        <button className="micBtn" onClick={start} aria-label={t.voiceTitle} aria-pressed={state === 'listening'}>
          <span className="micRing r1" /><span className="micRing r2" />
          <svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></svg>
        </button>
        <div className="voiceText">
          {state === 'listening' ? (
            <>
              <div className="wave" aria-hidden>{Array.from({ length: 12 }, (_, i) => <i key={i} style={{ animationDelay: `${(i % 6) * 0.09}s` }} />)}</div>
              <div className="heard">{heard || t.voiceListening}</div>
              <div className="voiceHint">{t.voiceTapToFinish}</div>
              <div className="quietBar" aria-hidden><i style={{ transform: `scaleX(${1 - quiet})` }} /></div>
            </>
          ) : state === 'error' ? (
            <div className="heard bad">{heard || t.voiceNotUnderstood}</div>
          ) : state === 'done' ? (
            <div className="heard">«{heard || typed}»</div>
          ) : (
            <>
              <b>{t.voiceTitle}</b>
              <small>{t.voiceExample}</small>
            </>
          )}
        </div>
        {Ctor && (
          <button className="kbBtn" onClick={() => setTyping(!typing)} aria-label={t.voiceType} title={t.voiceType}>
            <svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" /></svg>
          </button>
        )}
      </div>
      {typing && (
        <form className="voiceType" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { setHeard(typed); apply(typed); } }}>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t.voiceExample.replace(/[«»“”]/g, '')} />
          <button type="submit">OK</button>
        </form>
      )}
      {chips.length > 0 && (
        <div className="voiceChips">
          {chips.map((c, i) => <span key={c} style={{ animationDelay: `${i * 0.07}s` }}>✓ {c}</span>)}
        </div>
      )}
    </div>
  );
}
