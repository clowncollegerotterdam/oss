/**
 * Pure helpers for the store updater: parsing, normalizing, and merging.
 * Nothing in this file touches the network or the disk, so it is unit tested.
 */

import {DAYS, distanceKm, holidayName} from '../search.js';

export {DAYS, distanceKm};

const DAY_NAMES = [
  'maandag|ma', 'dinsdag|di', 'woensdag|wo', 'donderdag|do',
  'vrijdag|vrij|vr', 'zaterdag|za', 'zondag|zo',
];
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ',
  ndash: '-', mdash: '-', euml: 'ë', eacute: 'é', iuml: 'ï', ouml: 'ö',
};

/** Chains whose entries at one address are always the same shop counter. */
const CHAIN_RE =
  /phone ?house|phone connect|telecombinatie|\btc\b|optie ?1|ritel|media ?markt|kubico|novocom|welcom/i;

/** Words that say nothing about whether two names are the same business. */
const GENERIC_WORDS = new Set([
  'telecom', 'gsm', 'shop', 'phone', 'the', 'ict', 'nederland', 'services',
  'bv', 'vof', 'van', 'den', 'der',
]);

/** Decodes the HTML entities that occur on the crawled pages. */
export function decodeEntities(text) {
  return text.replace(/&(#x?[\da-f]+|[a-z]+);/gi, (match, code) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? match;
    const isHex = code[1].toLowerCase() === 'x';
    const point = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  });
}

/** Reduces an HTML page to its visible text on one line. */
export function htmlToText(html) {
  const visible = html
      .replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
  return decodeEntities(visible).replace(/\s+/g, ' ').trim();
}

/** Returns the postcode as "1234AB", or an empty string if it is invalid. */
export function normalizePostcode(value) {
  const match = /^\s*([1-9]\d{3})\s*([a-z]{2})\b/i.exec(value ?? '');
  return match ? match[1] + match[2].toUpperCase() : '';
}

/** Title-cases an all-caps Dutch place name: "DEN HAAG" -> "Den Haag". */
export function placeCase(value) {
  const small = new Set(['aan', 'de', 'den', 'der', 'en', 'het', 'op', 'van',
    'bij', 'in', 'ter', 'ten', 'a/d']);
  return value.trim().toLowerCase().split(/\s+/).map((word, index) => {
    if (index > 0 && small.has(word)) return word;
    return word
        .replace(/(^|[-('])(\p{L})/gu, (all, pre, ch) => pre + ch.toUpperCase())
        .replace(/^'S-/i, '\'s-').replace(/^'T$/i, '\'t')
        .replace(/^Ij/, 'IJ');
  }).join(' ');
}

/**
 * Reads a weekly schedule from page text such as
 * "Maandag 13:00 - 18:00 Dinsdag 09.30 17.30 ... Zondag Gesloten".
 * @return {?Object<string, string[]>} Spans per day, [] when closed, or null
 *     when fewer than five days were found (too little to trust).
 */
export function parseWeek(text) {
  const time = '(\\d{1,2})[:.](\\d{2})';
  const span = `${time}\\s*(?:u|uur)?\\s*(?:-|–|—|tot|t/m)?\\s*${time}`;
  const starts = [];
  let from = text.search(/\b(maandag|ma)\b:?\s*(\d{1,2}[:.]\d{2}|gesloten)/i);
  if (from < 0) return null;
  for (const names of DAY_NAMES) {
    const match = new RegExp(`\\b(?:${names})\\b`, 'i').exec(text.slice(from));
    starts.push(match ? from + match.index : -1);
    if (match) from += match.index + match[0].length;
  }
  const week = {};
  let found = 0;
  DAYS.forEach((day, index) => {
    week[day] = null;
    if (starts[index] < 0) return;
    const next = starts.slice(index + 1).find((start) => start >= 0);
    const segment =
        text.slice(starts[index], Math.min(next ?? Infinity, starts[index] + 60));
    const spans = [...segment.matchAll(new RegExp(span, 'gi'))]
        .map((m) => `${m[1].padStart(2, '0')}:${m[2]}-${m[3].padStart(2, '0')}:${m[4]}`)
        .filter((value) => value.slice(0, 5) < value.slice(6))
        // Drop a second span that overlaps the first: that is a page typo.
        .filter((value, i, all) => i === 0 || value.slice(0, 5) >= all[0].slice(6));
    if (spans.length) week[day] = spans;
    else if (/gesloten/i.test(segment)) week[day] = [];
    if (week[day]) found++;
  });
  return found >= 5 ? week : null;
}

/** Reads the schema.org hours ("Mo 13:00 - 18:00") on an odido.nl shop page. */
export function parseOdidoHours(html) {
  const block = /"openingHoursSpecification"\s*:\s*\[([^\]]*)\]/.exec(html);
  if (!block) return null;
  const codes = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  const week = {};
  codes.forEach((code, index) => {
    const match = new RegExp(
        `"${code}\\s+(?:(\\d{2}:\\d{2})\\s*-\\s*(\\d{2}:\\d{2})|([^"]*))"`, 'i')
        .exec(block[1]);
    week[DAYS[index]] = !match ? null : match[1] ? [`${match[1]}-${match[2]}`] : [];
  });
  return Object.values(week).filter(Boolean).length >= 5 ? week : null;
}

/** Converts the OpenStreetMap opening_hours syntax used by ordinary shops. */
export function parseOsmHours(value) {
  const codes = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  const week = Object.fromEntries(DAYS.map((day) => [day, []]));
  for (const rule of value.split(';').map((part) => part.trim()).filter(Boolean)) {
    const match = /^([A-Za-z,\s-]+?)\s+(off|closed|[\d:,\s-]+)$/.exec(rule);
    if (!match) return null;
    const spans = /off|closed/.test(match[2]) ? [] :
      match[2].split(',').map((span) => span.replace(/\s/g, ''));
    for (const part of match[1].split(',').map((item) => item.trim())) {
      if (part === 'PH') continue;
      const [first, last = first] = part.split('-').map((c) => codes.indexOf(c));
      if (first < 0 || last < 0) return null;
      for (let i = first; i <= last; i++) week[DAYS[i]] = spans;
    }
  }
  return week;
}

/** True when two weeks agree on every day that both of them specify. */
export function sameWeek(a, b) {
  return DAYS.every((day) =>
    !a[day] || !b[day] || a[day].join() === b[day].join());
}

/** True when two entries at one address are the same business. */
export function isSameBusiness(a, b) {
  const words = (name) => new Set(name.toLowerCase().match(/[\p{L}\d]{3,}/gu)
      ?.filter((word) => !GENERIC_WORDS.has(word)));
  const citySet = words(a.city);
  const wordsB = words(b.name);
  const overlap = [...words(a.name)]
      .some((word) => wordsB.has(word) && !citySet.has(word));
  return overlap || CHAIN_RE.test(a.name) || CHAIN_RE.test(b.name);
}

/** Splits "1234 AB PLACE" into a postcode and a place name. */
export function splitAddressLine(line) {
  const postcode = normalizePostcode(line);
  const place = line.replace(/^\s*[1-9]\d{3}\s*[a-z]{2}\s*/i, '').trim();
  return {postcode, city: place === place.toUpperCase() ? placeCase(place) : place};
}

/**
 * Lists the weekdays within a week of the date that have special hours.
 * Chain sites overwrite the regular schedule around these days.
 */
export function holidayWeekdays(date) {
  const days = new Set();
  for (let offset = -6; offset <= 6; offset++) {
    const day = new Date(date.getTime() + offset * 86_400_000);
    if (holidayName(day)) days.add(DAYS[(day.getUTCDay() + 6) % 7]);
  }
  return [...days];
}

/** Formats a Dutch number for display, or returns undefined if it is invalid. */
export function formatPhone(value) {
  const digits = (value ?? '').replace(/^\+31|^0031/, '0').replace(/\D/g, '');
  if (!/^0\d{9}$/.test(digits)) return undefined;
  const threeDigitArea =
      /^0(1[035]|2[0346]|3[03568]|4[0356]|5[0358]|7[0-9]|8[458])/.test(digits);
  const split = digits.startsWith('06') ? 2 : threeDigitArea ? 3 : 4;
  return `${digits.slice(0, split)}-${digits.slice(split)}`;
}

/** Minutes that a store is open on one day. */
function openMinutes(spans) {
  const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return (spans ?? []).reduce((total, span) =>
    total + minutes(span.slice(6)) - minutes(span.slice(0, 5)), 0);
}

/**
 * Combines newly read hours with the earlier ones. Around a holiday, a shorter
 * day is the special schedule, so the earlier regular hours stay.
 */
export function mergeWeek(fresh, earlier, date) {
  const merged = {...fresh};
  for (const day of holidayWeekdays(date)) {
    if (openMinutes(earlier?.[day]) > openMinutes(fresh[day])) {
      merged[day] = earlier[day];
    }
  }
  return merged;
}
