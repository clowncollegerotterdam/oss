/**
 * Store search: query parsing, typo-tolerant matching, and ranking.
 * Pure functions without DOM access, shared by the page and the tests.
 */

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const EARTH_RADIUS_KM = 6371.0088;
const MINUTES_PER_DAY = 1440;
const MAX_QUERY_LENGTH = 120;
/** Words this short must match exactly; longer ones may contain a typo. */
const MIN_FUZZY_LENGTH = 5;
const FILLER_WORDS = new Set(['odido', 'winkel', 'winkels', 'shop', 'store',
  'in', 'bij', 'near', 'nl', 'nederland']);
/** What people type -> what the store list says. */
const SYNONYMS = {
  'mediamarkt': 'media markt', 'mm': 'media markt', 'tc': 'telecombinatie',
  'phonehouse': 'phone house', 'phoneconnect': 'phone connect',
  'optie1': 'optie 1', 's-gravenhage': 'den haag', 'the hague': 'den haag',
  's-hertogenbosch': 'den bosch',
  'adam': 'amsterdam', 'rdam': 'rotterdam',
};

/** Lowercases, strips accents and punctuation, and expands synonyms. */
export function normalize(text) {
  let value = text.slice(0, MAX_QUERY_LENGTH).toLowerCase()
      .normalize('NFD').replace(/\p{M}/gu, '').replace(/['’`]/g, '');
  for (const [from, to] of Object.entries(SYNONYMS)) {
    value = value.replace(
        new RegExp(`(^|[\\s,])${from}(?=$|[\\s,])`, 'g'), `$1${to}`);
  }
  return value.replace(/[^a-z0-9]+/g, ' ').trim();
}

/** True when two words differ by at most one edit or one swap of neighbors. */
export function isOneEditApart(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return restA.slice(1) === restB.slice(1) || restA === restB.slice(1) ||
      restA.slice(1) === restB ||
      (restA[0] === restB[1] && restA[1] === restB[0] &&
       restA.slice(2) === restB.slice(2));
}

/** Prepares the searchable words of each store once, at load time. */
export function buildIndex(stores) {
  return stores.map((store) => {
    const words = (text) => normalize(text).split(' ').filter(Boolean);
    return {
      store,
      name: [...new Set([store.name, ...store.aka].flatMap(words))],
      city: words(store.city),
      street: [...words(store.street), store.postcode.toLowerCase(),
        store.postcode.slice(0, 4)],
    };
  });
}

/** Scores one query word against a list of words: 0 is no match. */
function scoreWord(word, candidates, mayBeTypo) {
  let best = 0;
  // "Langestraat 3" must not find number 33; a postcode area still may.
  const isHouseNumber = /^\d{1,3}$/.test(word);
  for (const candidate of candidates) {
    if (candidate === word) return 10;
    if (isHouseNumber) continue;
    if (candidate.startsWith(word)) best = Math.max(best, 7);
    else if (word.length >= 4 && candidate.includes(word)) best = Math.max(best, 4);
    else if (mayBeTypo && word.length >= MIN_FUZZY_LENGTH &&
        isOneEditApart(word, candidate)) best = Math.max(best, 3);
  }
  return best;
}

/**
 * Finds stores whose name, street, or city matches every word of the query.
 * @return {{matches: Array, city: string}} Matches, best first. `city` is set if
 *     the query is the start of one town name, so that the caller can rank by
 *     distance from that town instead.
 */
export function searchText(index, raw) {
  const all = normalize(raw).split(' ').filter(Boolean);
  const meaningful = all.filter((word) => !FILLER_WORDS.has(word));
  const words = meaningful.length ? meaningful : all;
  if (!words.length) return {matches: [], city: ''};
  const run = (mayBeTypo) => index.flatMap((entry) => {
    let score = 0;
    let cityWords = 0;
    for (const word of words) {
      const city = scoreWord(word, entry.city, mayBeTypo);
      const name = scoreWord(word, entry.name, mayBeTypo);
      const street = scoreWord(word, entry.street, mayBeTypo);
      const best = Math.max(city * 1.1, name, street * 0.9);
      if (!best) return [];
      if (city) cityWords++;
      score += best;
    }
    return [{store: entry.store, score, isCity: cityWords === words.length}];
  });
  const exact = run(false);
  const matches = (exact.length ? exact : run(true)).sort((a, b) =>
    b.score - a.score || a.store.name.localeCompare(b.store.name, 'nl'));
  // "zwol" also finds Zwolsestraat, so most matches decide.
  const cities = new Set(matches.filter((match) => match.isCity).map((match) => match.store.city));
  const isMostlyCity = matches.filter((match) => match.isCity).length > matches.length / 2;
  return {matches, city: isMostlyCity && cities.size === 1 ? [...cities][0] : ''};
}

/**
 * Splits "ritel groningen" into a store name and a place, for when no store
 * has both. Returns null if the query does not contain one of each.
 */
export function splitNameAndPlace(index, raw) {
  const words = normalize(raw).split(' ').filter((word) => !FILLER_WORDS.has(word));
  const cityNames = new Set(index.map((entry) => entry.city.join(' ')));
  for (let length = words.length - 1; length > 0; length--) {
    for (const [place, name] of [
      [words.slice(-length), words.slice(0, -length)],
      [words.slice(0, length), words.slice(length)],
    ]) {
      if (!cityNames.has(place.join(' '))) continue;
      const find = (mayBeTypo) => index
          .filter((entry) =>
            name.every((word) => scoreWord(word, entry.name, mayBeTypo) > 0))
          .map((entry) => entry.store);
      const exact = find(false);
      const stores = exact.length ? exact : find(true);
      if (stores.length) return {place: place.join(' '), name: name.join(' '), stores};
    }
  }
  return null;
}

/** Great-circle distance in kilometers. */
export function distanceKm(a, b) {
  const rad = (degrees) => degrees * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) *
      Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Stores this much further than the nearest one are no real alternative. */
const DETOUR_KM = 8;
const MIN_NEARBY = 3;
const MAX_NEARBY = 10;

/**
 * Selects the stores that a customer could go to instead of the nearest one.
 * @param {!Array<{km: number}>} rows Stores, nearest first.
 */
export function selectNearby(rows) {
  const count = rows.findIndex((row) => row.km > rows[0].km + DETOUR_KM);
  return rows.slice(0, Math.min(MAX_NEARBY,
      Math.max(MIN_NEARBY, count < 0 ? rows.length : count)));
}

/** Tells whether the nearest store is open, and if not, which one is. */
export function summarizeNearby(rows) {
  const nearby = selectNearby(rows);
  const isOpen = ({status}) => status.state === 'open';
  return {
    nearest: nearby[0],
    nearestOpen: nearby.find(isOpen) ?? null,
    closed: nearby.filter(({status}) => ['closed', 'gone'].includes(status.state)).length,
    total: nearby.length,
  };
}

/**
 * Returns the Dutch wall clock: a weekday index (Monday is 0), the minutes since
 * midnight, and the date.
 */
export function dutchClock(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam', weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return {
    day: DAYS.indexOf(parts.weekday.toLowerCase()),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    date: date.toLocaleDateString('sv-SE', {timeZone: 'Europe/Amsterdam'}),
  };
}

/** Returns the date that is a number of days later, as "2027-01-31". */
function addDays(iso, days) {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Returns the opening hours on a day. Hours for one date go first. */
export function hoursOn(store, clock, inDays = 0) {
  return store.special?.[addDays(clock.date, inDays)] ??
      store.hours?.[DAYS[(clock.day + inDays) % 7]] ?? null;
}

/**
 * Lists the days on which the second source has other hours, such as
 * "Fri 09:30–20:30".
 */
export function describeDifferences(store) {
  const other = store.otherHours?.hours;
  if (!other || !store.hours) return '';
  const differs = Object.fromEntries(DAYS.map((day) => [day,
    other[day] && store.hours[day] && other[day].join() !== store.hours[day].join() ?
      other[day] : null]));
  return describeWeek(differs).split(', ').filter((part) => !part.endsWith('unknown')).join(', ');
}

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Writes a week on one line, such as "Mon 13:00–18:00, Tue–Fri 10:00–18:00". */
export function describeWeek(hours) {
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const texts = DAYS.map((day) => !hours[day] ? 'unknown' :
    hours[day].join(' and ').replaceAll('-', '–') || 'closed');
  const parts = [];
  for (let start = 0; start < DAYS.length;) {
    let end = start;
    while (texts[end + 1] === texts[start]) end++;
    parts.push(`${names[start]}${end > start ? `–${names[end]}` : ''} ${texts[start]}`);
    start = end + 1;
  }
  return parts.join(', ');
}

/**
 * Works out whether a store is open.
 * @return {{state: string, until: (string|undefined), opens: (string|undefined),
 *     inDays: (number|undefined), minutesLeft: (number|undefined)}}
 *     The state is open, closed, unknown, or gone (permanently closed).
 */
export function openingStatus(store, clock) {
  if (store.closed) return {state: 'gone'};
  const today = hoursOn(store, clock);
  if (!today) return {state: 'unknown'};
  for (const span of today) {
    const [from, to] = span.split('-');
    if (clock.minutes >= toMinutes(from) && clock.minutes < toMinutes(to)) {
      return {state: 'open', until: to, minutesLeft: toMinutes(to) - clock.minutes};
    }
  }
  for (let inDays = 0; inDays <= 7; inDays++) {
    const spans = hoursOn(store, clock, inDays) ?? [];
    const next = spans.find((span) =>
      inDays * MINUTES_PER_DAY + toMinutes(span.slice(0, 5)) > clock.minutes);
    if (next) return {state: 'closed', opens: next.slice(0, 5), inDays};
  }
  return {state: 'closed'};
}

/** Returns Easter Sunday of a year (Gregorian computus) as a UTC date. */
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = (19 * a + b - Math.floor(b / 4) -
      Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const e = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - d - (c % 4)) % 7;
  const f = d + e - 7 * Math.floor((a + 11 * d + 22 * e) / 451) + 114;
  return new Date(Date.UTC(year, Math.floor(f / 31) - 1, (f % 31) + 1));
}

/** Days on which Dutch stores often close or close early, by month-day. */
const FIXED_HOLIDAYS = {
  '01-01': 'New Year’s Day', '04-27': 'King’s Day', '05-05': 'Liberation Day',
  '12-24': 'Christmas Eve', '12-25': 'Christmas Day', '12-26': 'Boxing Day',
  '12-31': 'New Year’s Eve',
};
const EASTER_HOLIDAYS = {
  '-2': 'Good Friday', '0': 'Easter Sunday', '1': 'Easter Monday',
  '39': 'Ascension Day', '49': 'Whit Sunday', '50': 'Whit Monday',
};

/** Returns the name of the holiday on a date, or undefined. */
export function holidayName(date) {
  const iso = date.toLocaleDateString('sv-SE', {timeZone: 'Europe/Amsterdam'});
  const easter = easterSunday(Number(iso.slice(0, 4)));
  const offset = Math.round((Date.parse(iso) - easter.getTime()) / 86_400_000);
  return FIXED_HOLIDAYS[iso.slice(5)] ?? EASTER_HOLIDAYS[offset];
}
