/**
 * Voice input: the browser's own speech recognition (no API key) + a small parser that turns
 * "Dallas to Atlanta, sleeper 4 hours, cycle 40" / "из Далласа в Атланту, слипер 4 часа, цикл 40"
 * into form values. Pure functions, no network.
 */

export interface VoiceResult {
  from?: string;
  to?: string;
  status?: 'sleeper' | 'off' | 'drive';
  /** minutes already resting (sleeper / off duty) */
  restMin?: number;
  /** remaining Drive, minutes */
  driveMin?: number;
  /** remaining Cycle, minutes */
  cycleMin?: number;
  miles?: number;
}

// ---- spoken numbers -> digits ----
const UNITS: Record<string, number> = {
  // en
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  // ru
  'ноль': 0, 'один': 1, 'одна': 1, 'одного': 1, 'два': 2, 'две': 2, 'двух': 2, 'три': 3, 'трёх': 3, 'трех': 3, 'четыре': 4, 'четырёх': 4, 'четырех': 4,
  'пять': 5, 'пяти': 5, 'шесть': 6, 'шести': 6, 'семь': 7, 'семи': 7, 'восемь': 8, 'восьми': 8, 'девять': 9, 'девяти': 9, 'десять': 10, 'десяти': 10,
  'одиннадцать': 11, 'двенадцать': 12, 'тринадцать': 13, 'четырнадцать': 14, 'пятнадцать': 15, 'шестнадцать': 16, 'семнадцать': 17, 'восемнадцать': 18, 'девятнадцать': 19,
  // ro
  unu: 1, una: 1, 'o': 1, doi: 2, 'două': 2, doua: 2, trei: 3, patru: 4, cinci: 5, 'șase': 6, sase: 6, 'șapte': 7, sapte: 7, opt: 8, 'nouă': 9, noua: 9, zece: 10,
  unsprezece: 11, doisprezece: 12, treisprezece: 13, paisprezece: 14, cincisprezece: 15, 'șaisprezece': 16, 'șaptesprezece': 17, optsprezece: 18, 'nouăsprezece': 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  'двадцать': 20, 'тридцать': 30, 'сорок': 40, 'пятьдесят': 50, 'шестьдесят': 60, 'семьдесят': 70, 'восемьдесят': 80, 'девяносто': 90,
  'douăzeci': 20, douazeci: 20, treizeci: 30, patruzeci: 40, cincizeci: 50, 'șaizeci': 60, saizeci: 60, 'șaptezeci': 70, saptezeci: 70, optzeci: 80, 'nouăzeci': 90,
};

function wordsToDigits(text: string): string {
  const toks = text.split(/(\s+)/);
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i];
    const tens = TENS[w];
    if (tens !== undefined) {
      // "forty five" / "сорок пять" / "patruzeci și cinci"
      let j = i + 2;
      if (toks[j] === 'și' || toks[j] === 'si' || toks[j] === 'and') j += 2;
      const u = UNITS[toks[j]];
      if (u !== undefined && u < 10) { out.push(String(tens + u)); i = j; continue; }
      out.push(String(tens)); continue;
    }
    const u = UNITS[w];
    out.push(u !== undefined && w !== 'o' ? String(u) : w);
  }
  return out.join('')
    .replace(/\b(\d+)\s+(?:and a half|с половиной|și jumătate|si jumatate)/g, '$1.5')
    .replace(/полтора|полторы/g, '1.5')
    .replace(/(?:^|\s)(?:half an hour|полчаса|jumătate de oră)/g, ' 0.5 h');
}

const HOUR = String.raw`(?:hours?|hrs?|h|час(?:а|ов)?|ч|ore|oră|ora)`;
const MIN = String.raw`(?:minutes?|mins?|минут[аы]?|мин|minute|min)`;
/** "4", "4.5", "4:30", "4 hours 30 minutes", "4 часа 30 минут" -> minutes */
const DUR = String.raw`(\d{1,3}:\d{2}|\d{1,3}(?:[.,]\d+)?)(?:\s*${HOUR})?(?:\s+(\d{1,2})\s*${MIN})?`;
function durToMin(num: string, extraMin?: string): number {
  let m: number;
  if (num.includes(':')) { const [h, mm] = num.split(':'); m = Number(h) * 60 + Number(mm); }
  else m = Math.round(Number(num.replace(',', '.')) * 60);
  return m + (extraMin ? Number(extraMin) : 0);
}

const SLEEPER = String.raw`(?:sleeper(?:\s+berth)?|sleep(?:ing)?|слипер[еа]?|спальник[еа]?|спит|сплю|в\s+слипере|dorm(?:e)?)`;
const OFF = String.raw`(?:off[\s-]?duty|off|офф?[\s-]?(?:дьюти|дюти)?|отдыха?ет|на\s+отдыхе|liber|odihn[ăa])`;
const DRIVE_ST = String.raw`(?:driving|on\s+the\s+road|еде[тм]|еду|в\s+пути|за\s+рул[её]м|conduce|merge)`;
const CYCLE = String.raw`(?:cycle|цикл[аеу]?|сайкл[аеу]?|ciclu(?:l)?)`;
const DRIVE = String.raw`(?:drive|драйв[аеу]?|condus)`;
const MILES = String.raw`(?:miles?|миль|мили|милей|mile|mi)`;
const KEYWORDS = [SLEEPER, OFF, DRIVE_ST, CYCLE, DRIVE, String.raw`\d+\s*${MILES}`, 'status', 'статус'].join('|');
// a place name runs until punctuation, the end, or the next keyword
const PLACE_END = String.raw`(?=\s*[,.;!?]|\s*$|\s+(?:and\s+|и\s+|și\s+)?(?:${KEYWORDS})(?:\s|$|[,.]))`;

export function parseVoice(raw: string): VoiceResult {
  const text = wordsToDigits(raw.toLowerCase().replace(/[“”«»"]/g, ' ').replace(/\s+/g, ' ').trim());
  const r: VoiceResult = {};

  // route: "from X to Y" / "из X в Y" / "от X до Y" / "de la X la Y" / "din X în Y" / "X to Y" at the start
  const route =
    new RegExp(String.raw`(?:^|\s)(?:from|из|от|de\s+la|din)\s+(.+?)\s+(?:to|в|во|до|la|în|in|spre)\s+(.+?)${PLACE_END}`).exec(text) ??
    new RegExp(String.raw`^(?:route\s+|маршрут\s+|ruta\s+)?(.+?)\s+(?:to|до|—|-|–|la|în|spre)\s+(.+?)${PLACE_END}`).exec(text);
  if (route) {
    const clean = (s: string) => s.replace(/^(?:the|city of|город|orașul)\s+/, '').trim();
    r.from = clean(route[1]);
    r.to = clean(route[2]);
  }

  const after = (kw: string) => new RegExp(String.raw`${kw}\s*(?:is|=|:|for|на|уже|already|deja|de|—|-)?\s*(?:уже\s+|already\s+|deja\s+)?${DUR}`).exec(text);
  const before = (kw: string) => new RegExp(String.raw`${DUR}\s+(?:in\s+(?:the\s+)?|в\s+)?${kw}`).exec(text);

  const sl = after(SLEEPER) ?? before(SLEEPER);
  const of = after(OFF) ?? before(OFF);
  if (sl) { r.status = 'sleeper'; r.restMin = durToMin(sl[1], sl[2]); }
  else if (of) { r.status = 'off'; r.restMin = durToMin(of[1], of[2]); }
  else if (new RegExp(SLEEPER).test(text)) { r.status = 'sleeper'; r.restMin = 0; }
  else if (new RegExp(String.raw`(?:^|\s)${OFF}(?:\s|$|[,.])`).test(text)) { r.status = 'off'; r.restMin = 0; }

  const cy = after(CYCLE) ?? before(CYCLE);
  if (cy) r.cycleMin = durToMin(cy[1], cy[2]);
  const dr = after(DRIVE) ?? new RegExp(String.raw`${DUR}\s+(?:of\s+)?${DRIVE}`).exec(text);
  if (dr) { r.driveMin = durToMin(dr[1], dr[2]); r.status ??= 'drive'; }
  if (!r.status && new RegExp(DRIVE_ST).test(text)) r.status = 'drive';

  const mi = new RegExp(String.raw`(\d[\d\s,.]*?)\s*${MILES}(?:\s|$|[,.])`).exec(text);
  if (mi) r.miles = Number(mi[1].replace(/[\s,]/g, ''));
  return r;
}

/** Russian / Romanian place names come declined ("из Далласа в Атланту"): spellings to try in the search. */
export function nameVariants(name: string): string[] {
  const n = name.trim();
  const out = [n];
  if (/[а-яё]/i.test(n)) {
    const w = n.split(' ');
    const last = w.pop()!;
    const stems = [last.replace(/(ом|ем|ой|ей|ую|ах|ях)$/, ''), last.replace(/[аеиоуыюя]$/, ''), last.replace(/[уеы]$/, 'а'), last.replace(/[ауеиы]$/, '')];
    for (const s of stems) if (s && s !== last) out.push([...w, s].join(' '));
  }
  return [...new Set(out)];
}

// ---- browser speech recognition ----
interface SR {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type SRCtor = new () => SR;
export function speechCtor(): SRCtor | null {
  const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
export type { SR };
