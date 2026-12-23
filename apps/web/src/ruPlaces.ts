/**
 * Russian names of US freight cities and states -> English, so a phrase like
 * "из Хьюстона в Нового Орлеана" can be searched (the map search only knows Latin names).
 * Declined forms are matched by word stems.
 */

const CITIES = `Даллас=Dallas|Хьюстон=Houston|Остин=Austin|Сан-Антонио=San Antonio|Эль-Пасо=El Paso|Ларедо=Laredo|Форт-Уэрт=Fort Worth|Форт-Ворт=Fort Worth
Атланта=Atlanta|Чикаго=Chicago|Нью-Йорк=New York|Лос-Анджелес=Los Angeles|Лос-Анжелес=Los Angeles|Сан-Франциско=San Francisco|Сан-Диего=San Diego
Сакраменто=Sacramento|Финикс=Phoenix|Феникс=Phoenix|Тусон=Tucson|Лас-Вегас=Las Vegas|Денвер=Denver|Солт-Лейк-Сити=Salt Lake City|Альбукерке=Albuquerque
Оклахома-Сити=Oklahoma City|Талса=Tulsa|Канзас-Сити=Kansas City|Сент-Луис=St. Louis|Мемфис=Memphis|Нэшвилл=Nashville|Нашвилл=Nashville|Нэшвилл=Nashville
Луисвилл=Louisville|Индианаполис=Indianapolis|Колумбус=Columbus|Кливленд=Cleveland|Цинциннати=Cincinnati|Детройт=Detroit|Питтсбург=Pittsburgh
Филадельфия=Philadelphia|Балтимор=Baltimore|Бостон=Boston|Майами=Miami|Орландо=Orlando|Тампа=Tampa|Джексонвилл=Jacksonville|Шарлотт=Charlotte
Роли=Raleigh|Ричмонд=Richmond|Норфолк=Norfolk|Новый Орлеан=New Orleans|Батон-Руж=Baton Rouge|Шривпорт=Shreveport|Бирмингем=Birmingham
Монтгомери=Montgomery|Мобил=Mobile|Литл-Рок=Little Rock|Литтл-Рок=Little Rock|Омаха=Omaha|Де-Мойн=Des Moines|Миннеаполис=Minneapolis|Милуоки=Milwaukee
Фарго=Fargo|Су-Фолс=Sioux Falls|Бисмарк=Bismarck|Биллингс=Billings|Бойсе=Boise|Спокан=Spokane|Сиэтл=Seattle|Сиэттл=Seattle|Портленд=Portland|Такома=Tacoma
Фресно=Fresno|Бейкерсфилд=Bakersfield|Онтарио=Ontario CA|Риверсайд=Riverside|Сан-Бернардино=San Bernardino|Стоктон=Stockton|Модесто=Modesto|Рино=Reno
Флагстафф=Flagstaff|Амарилло=Amarillo|Лаббок=Lubbock|Абилин=Abilene|Мидленд=Midland|Одесса=Odessa TX|Корпус-Кристи=Corpus Christi|Браунсвилл=Brownsville
Мак-Аллен=McAllen|Макаллен=McAllen|Уэйко=Waco|Тайлер=Tyler|Спрингфилд=Springfield|Уичито=Wichita|Топика=Topeka|Линкольн=Lincoln|Шайенн=Cheyenne
Ларами=Laramie|Покателло=Pocatello|Гэри=Gary|Форт-Уэйн=Fort Wayne|Толидо=Toledo|Толедо=Toledo|Колумбия=Columbia|Чарлстон=Charleston|Чарльстон=Charleston
Саванна=Savannah|Огаста=Augusta|Ноксвилл=Knoxville|Чаттануга=Chattanooga|Ньюарк=Newark|Аллентаун=Allentown|Гаррисберг=Harrisburg|Харрисберг=Harrisburg
Скрантон=Scranton|Буффало=Buffalo|Олбани=Albany|Сиракьюс=Syracuse|Рочестер=Rochester|Хартфорд=Hartford|Провиденс=Providence|Гринсборо=Greensboro
Гринвилл=Greenville|Лексингтон=Lexington|Эвансвилл=Evansville|Пеория=Peoria|Рокфорд=Rockford|Джолиет=Joliet|Гранд-Рапидс=Grand Rapids|Лансинг=Lansing
Дулут=Duluth|Мэдисон=Madison|Грин-Бей=Green Bay|Сидар-Рапидс=Cedar Rapids|Давенпорт=Davenport|Су-Сити=Sioux City|Джоплин=Joplin|Форт-Смит=Fort Smith
Тексаркана=Texarkana|Лафайет=Lafayette|Галфпорт=Gulfport|Таллахасси=Tallahassee|Пенсакола=Pensacola|Форт-Лодердейл=Fort Lauderdale|Уэст-Палм-Бич=West Palm Beach
Колорадо-Спрингс=Colorado Springs|Пуэбло=Pueblo|Гранд-Джанкшен=Grand Junction|Огден=Ogden|Прово=Provo|Сент-Джордж=St. George|Кингман=Kingman|Барстоу=Barstow
Юма=Yuma|Нидлс=Needles|Медфорд=Medford|Юджин=Eugene|Якима=Yakima|Каспер=Casper|Рапид-Сити=Rapid City|Норт-Платт=North Platte|Салина=Salina|Додж-Сити=Dodge City
Сан-Хосе=San Jose|Окленд=Oakland|Лонг-Бич=Long Beach|Вашингтон=Washington DC`;

const STATES = `Техас=TX|Калифорния=CA|Флорида=FL|Джорджия=GA|Иллинойс=IL|Огайо=OH|Аризона=AZ|Невада=NV|Нью-Мексико=NM|Оклахома=OK|Луизиана=LA|Теннесси=TN
Кентукки=KY|Индиана=IN|Миссури=MO|Арканзас=AR|Алабама=AL|Миссисипи=MS|Миссисиппи=MS|Колорадо=CO|Юта=UT|Орегон=OR|Пенсильвания=PA|Пенсильвании=PA
Мичиган=MI|Висконсин=WI|Миннесота=MN|Айова=IA|Канзас=KS|Небраска=NE|Северная Каролина=NC|Южная Каролина=SC|Виргиния=VA|Вирджиния=VA|Западная Виргиния=WV
Западная Вирджиния=WV|Мэриленд=MD|Нью-Джерси=NJ|Делавэр=DE|Коннектикут=CT|Массачусетс=MA|Вермонт=VT|Нью-Гэмпшир=NH|Мэн=ME|Род-Айленд=RI|Айдахо=ID
Монтана=MT|Вайоминг=WY|Северная Дакота=ND|Южная Дакота=SD|Штат Вашингтон=WA`;

/** Word stem good enough for Russian case endings: "Хьюстона" / "Хьюстоне" / "Хьюстон" -> "хьюстон". */
function stem(w: string): string {
  return w.replace(/(ого|ему|ому|ыми|ими|ой|ей|ый|ий|ая|ую|ом|ем|ах|ях|ам|ям|а|я|у|ю|е|и|ы|о|ь|й)$/, '');
}
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[-–—.]/g, ' ').replace(/\s+/g, ' ').trim();
const key = (s: string) => norm(s).split(' ').map(stem).join(' ');

function table(src: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const item of src.split(/[|\n]/)) {
    const [ru, en] = item.split('=');
    if (ru && en) m.set(key(ru), en.trim());
  }
  return m;
}
const CITY = table(CITIES);
const STATE = table(STATES);

const LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/**
 * "хьюстона техас" -> "Houston, TX"; "Нового Орлеана" -> "New Orleans"; Latin text comes back unchanged.
 * Unknown Cyrillic names are transliterated as a last try.
 */
export function placeToEnglish(name: string): string {
  if (!/[а-яё]/i.test(name)) return name;
  const words = norm(name).split(' ');
  for (let len = words.length; len >= 1; len--) {
    const city = CITY.get(words.slice(0, len).map(stem).join(' '));
    if (!city) continue;
    const rest = words.slice(len).filter((w) => w !== 'штат' && w !== 'в');
    const st = rest.length ? STATE.get(rest.map(stem).join(' ')) : undefined;
    return st ? `${city.replace(/ [A-Z]{2}$/, '')}, ${st}` : city;
  }
  const st = STATE.get(key(name));
  if (st) return st;
  return norm(name).split(' ').map((w) => [...stem(w)].map((c) => LAT[c] ?? c).join('')).join(' ');
}
