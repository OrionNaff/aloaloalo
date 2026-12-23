import type { Mode } from '@hos/engine';

export interface SavedEta {
  id: string;
  order: string;
  savedAtMs: number;
  etaMs: number;
  resumeAtMs: number | null;
  needsRest: boolean;
  needsRestart: boolean;
  mode: Mode;
  speedMph: number;
  miles: number;
  drive: string;
  shift: string;
  cycle: string;
  totalMin: number;
  drivingMin: number;
}

const KEY = 'hos-eta.saved.v1';

// Storage is isolated here so it can be swapped for Capacitor Preferences / AsyncStorage.
export function loadSaved(): SavedEta[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function persistSaved(list: SavedEta[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);
