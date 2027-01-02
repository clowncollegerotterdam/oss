#!/usr/bin/env node
/**
 * Rebuilds data/stores.json from public sources only.
 *
 *   node scripts/update-stores.mjs [--cache=DIR]
 *
 * 1. Lists every shop and partner that odido.nl/winkels shows, except MediaMarkt.
 * 2. Checks each address against the national address register (PDOK/BAG) and
 *    corrects postcodes and map pins that the register contradicts.
 * 3. Re-reads the opening hours on each odido.nl shop page and on the page of
 *    each partner that has one.
 * 4. Looks for missing phone numbers of partners: on the store pages of their
 *    chain, on their own website, and on OpenStreetMap.
 * 5. Keeps earlier researched hours, with the date they were last checked, when
 *    no page can confirm them.
 *
 * The output deliberately has no dealer codes, internal mailboxes, or staff
 * names. The feed exposes some of those, but the public site never shows them.
 */
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DAYS, distanceKm, findSpecialDates, formatPhone, htmlToText, isExcluded, isSameBusiness,
  mergeWeek, normalizePostcode, parseDatedHours, parseOdidoHours, parseWeek, splitAddressLine,
} from './lib.mjs';
import {findPartnerPhone, matchOpenStreetMap, openStreetMapUrl} from './phones.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORES_FILE = path.join(ROOT, 'data', 'stores.json');
const LIST_URL = 'https://www.odido.nl/Resources/SellingPoints.ashx?markers=all';
const BAG_URL = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
const USER_AGENT = 'OdidoStoreSearcher/2.0';
const MAX_BODY_BYTES = 5_000_000;
const MAX_ATTEMPTS = 5;
const PARTNER_TIMEOUT_MS = 10_000;
/** Odido answers 429 above roughly one request per second. */
const PAUSE_MS = {'www.odido.nl': 1200, 'api.pdok.nl': 30};
const DEFAULT_PAUSE_MS = 400;
/** A pin further than this from the registered address is moved. */
const MAX_PIN_ERROR_KM = 0.5;
/** Entries with the same name this close together are one store. */
const SAME_STORE_KM = 0.3;
/** Refuse to publish when the list shrinks by more than this. */
const MAX_SHRINK = 0.1;
const PARTNER_FLAG = 2;
/** Hours that no page confirmed for this long are dropped. */
const MAX_HOURS_AGE_MS = 365 * 86_400_000;
/** A run with more failures than this is not published. */
const MAX_FAILED = 0.2;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Lists phone numbers and hours per date of Odido shops. */
const LISTING_NAME = 'openingstijden.nl';
const LISTING_URL = `https://www.${LISTING_NAME}/Odido`;
/** Pages of other shops in the same town that are read to find the right one. */
const MAX_LISTINGS = 6;
/** The listing uses the everyday names of these towns. */
const LISTING_TOWNS = {'\'s-Gravenhage': 'Den Haag', '\'s-Hertogenbosch': 'Den Bosch'};

const today = new Date().toISOString().slice(0, 10);
const cacheDir = process.argv.find((arg) => arg.startsWith('--cache='))?.slice(8);
const nextSlot = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fetches a URL politely: one paced queue per host, honoring Retry-After. */
async function fetchText(url) {
  const cacheFile = cacheDir && path.join(
      cacheDir, createHash('sha256').update(url).digest('hex'));
  if (cacheFile) {
    const hit = await fs.readFile(cacheFile, 'utf8').catch(() => null);
    if (hit !== null) return hit;
  }
  const {host} = new URL(url);
  for (let attempt = 1; ; attempt++) {
    const slot = Math.max(Date.now(), nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + (PAUSE_MS[host] ?? DEFAULT_PAUSE_MS));
    await sleep(slot - Date.now());
    const response = await fetch(url, {
      headers: {'user-agent': USER_AGENT, 'accept-language': 'nl'},
      signal: AbortSignal.timeout(25_000),
    });
    if (response.ok) {
      const body = await response.text();
      if (body.length > MAX_BODY_BYTES) throw new Error(`Too large: ${url}`);
      if (cacheFile) await fs.writeFile(cacheFile, body);
      return body;
    }
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      const error = new Error(`HTTP ${response.status}: ${url}`);
      error.gone = response.status === 404 || response.status === 410;
      throw error;
    }
    const waitSeconds = Number(response.headers.get('retry-after')) || 15;
    nextSlot.set(host, Date.now() + (Math.min(waitSeconds, 120) + 1) * 1000);
  }
}

const pages = new Map();

/** Gets a page of a partner once. A missing website is normal, so there is no retry. */
function getPartnerPage(url) {
  if (!pages.has(url)) {
    pages.set(url, (async () => {
      const response = await fetch(url, {
        headers: {'user-agent': USER_AGENT, 'accept-language': 'nl'},
        signal: AbortSignal.timeout(PARTNER_TIMEOUT_MS),
      });
      const isPage = response.ok && /html/.test(response.headers.get('content-type') ?? '');
      if (!isPage) throw new Error(`HTTP ${response.status}: ${url}`);
      const html = await response.text();
      if (html.length > MAX_BODY_BYTES) throw new Error(`Too large: ${url}`);
      return {html, url: response.url};
    })());
  }
  return pages.get(url);
}

/** Adds the numbers that partners, or the people of OpenStreetMap, publish. */
async function findMissingPhones(stores, known, problems) {
  const missing = () => stores.filter((store) => !store.phone);
  // Most partners don't get a website in a week, so a full search is once a month.
  const isMonthly = new Date().getUTCDate() <= 7 || process.argv.includes('--all-phones');
  await forEachLimited(missing().filter((store) => store.kind === 'partner' &&
      (isMonthly || !known.has(store.id))), 12, async (store) => {
    try {
      const found = await findPartnerPhone(store, getPartnerPage);
      if (!found) return;
      store.phone = found.phone;
      store.phoneFrom = new URL(found.url).host.replace(/^www\./, '');
      store.url ??= found.url;
    } catch (error) {
      problems.push(`Phone of ${store.name}: ${error.message}`);
    }
  });
  try {
    const list = missing();
    const {elements} = JSON.parse(await fetchText(openStreetMapUrl(list)));
    for (const [store, phone] of matchOpenStreetMap(list, elements)) {
      store.phone = phone;
      store.phoneFrom = 'OpenStreetMap';
    }
  } catch (error) {
    problems.push(`OpenStreetMap: ${error.message}`);
  }
}

/** Runs the task for every item with limited concurrency. */
async function forEachLimited(items, limit, task) {
  const queue = [...items];
  await Promise.all(Array.from({length: limit}, async () => {
    while (queue.length) await task(queue.shift());
  }));
}

/** Compares an entry with the address register and corrects it in place. */
async function verifyAddress(store) {
  const query = `${store.street} ${store.postcode} ${store.city}`;
  const url = `${BAG_URL}?rows=1&fq=type:adres&q=${encodeURIComponent(query)}`;
  const doc = JSON.parse(await fetchText(url)).response.docs[0];
  const numbers = store.street.match(/\d+/g) ?? [];
  const sameStreet = doc && numbers.includes(String(doc.huisnummer)) &&
      store.street.toLowerCase().startsWith(doc.straatnaam.toLowerCase().slice(0, 5));
  if (!sameStreet) {
    store.address = 'unconfirmed';
    return;
  }
  const [lon, lat] = doc.centroide_ll.match(/-?[\d.]+/g).map(Number);
  const pinErrorKm = distanceKm(store, {lat, lon});
  const samePostcode = doc.postcode === store.postcode;
  const sameCity = doc.woonplaatsnaam.toLowerCase() === store.city.toLowerCase();
  // A different postcode is only a typo when the place or the pin still agrees.
  if (!samePostcode && !sameCity && pinErrorKm > MAX_PIN_ERROR_KM) {
    store.address = 'unconfirmed';
    return;
  }
  store.address = 'confirmed';
  store.city = doc.woonplaatsnaam;
  if (!samePostcode) {
    store.notes.push(`odido.nl lists postcode ${store.postcode}; the address ` +
        `register has ${doc.postcode}.`);
    store.postcode = doc.postcode;
    store.address = 'corrected';
  }
  if (pinErrorKm > MAX_PIN_ERROR_KM) {
    store.notes.push(`The odido.nl map pin is ${pinErrorKm.toFixed(1)} km off; ` +
        'this page uses the registered location.');
    store.lat = Number(lat.toFixed(6));
    store.lon = Number(lon.toFixed(6));
    store.address = 'corrected';
  }
}

/** Reuses the previous result if the address register does not answer. */
function keepAddress(store, old) {
  if (!old || old.street !== store.street) {
    store.address = 'unconfirmed';
    return;
  }
  for (const field of ['postcode', 'city', 'lat', 'lon', 'address']) store[field] = old[field];
  store.notes.push(...old.notes.filter((note) => note.includes('odido.nl')));
}

/** Re-reads hours, phone, and email from the store's own page. */
async function refreshFromPage(store) {
  const html = await fetchText(store.url);
  const isOdido = new URL(store.url).host === 'www.odido.nl';
  const text = htmlToText(html);
  const hours = isOdido ? parseOdidoHours(html) : parseWeek(text);
  if (hours) {
    store.hours = mergeWeek(hours, store.hours, new Date());
    store.hoursFrom = {name: new URL(store.url).host.replace(/^www\./, ''),
      url: store.url, checked: today};
  }
  if (isOdido) return;
  const emails = new Set((html.match(EMAIL_RE) ?? []).map((m) => m.toLowerCase()));
  // Publish an address only if the partner prints it on its own page.
  if (!emails.has(store.email?.toLowerCase())) delete store.email;
}

const slug = (text) => text.normalize('NFD').replace(/\p{M}|['.]/gu, '').trim()
    .replace(/(\d) ([A-Za-z])$/, '$1$2').replace(/\s+/g, '-');
const listingField = (html, name) => new RegExp(`"${name}": *"([^"]+)"`).exec(html)?.[1];

/**
 * Finds the pages of a shop on the listing, which has several forms of address
 * for the same shop, such as /Odido-Shop-Haarlem/Haarlem/Rivieradreef-41/.
 */
async function findListings(store, town) {
  const html = await fetchText(`${LISTING_URL}/${town}/`);
  const number = `-${/\d+/.exec(store.street)?.[0]}`;
  const street = slug(store.street).toLowerCase();
  const paths = [...new Set([...html.matchAll(/\/Odido[\w-]*\/[\w-]+\/([\w-]+)\//g)]
      .filter(([path]) => path.toLowerCase().split('/')[2].replace(/^s-/, '') ===
          slug(store.city).toLowerCase().replace(/^s-/, '') ||
          path.toLowerCase().split('/')[2] === town.toLowerCase())
      .map(([path]) => path))];
  // The same street and number go first, then the same number, then the same street.
  const rank = (path) => path.toLowerCase().includes(`/${street}/`) ? 0 :
    path.replace(/[a-z]?\/$/i, '').endsWith(number) ? 1 :
      path.toLowerCase().includes(`/${street.replace(/-?\d.*$/, '')}-`) ? 2 : 3;
  return paths.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_LISTINGS)
      .map((path) => `https://www.${LISTING_NAME}${path}`);
}

/**
 * Gets the phone number of an official shop, and its hours as a second source.
 * The listing has to be about the same address: the same postcode, or exactly
 * the same street and number, because some listings have an old postcode.
 */
async function refreshFromListing(store) {
  const town = slug(LISTING_TOWNS[store.city] ?? store.city);
  const street = slug(store.street);
  const first = `${LISTING_URL}/${town}/${street}/`;
  // An address that the listing doesn't know leads to another shop in the town,
  // so what counts is the address on the page itself.
  const isSame = (html) =>
    normalizePostcode(listingField(html, 'postalCode')) === store.postcode ||
      (slug(listingField(html, 'streetAddress') ?? '').toLowerCase() === street.toLowerCase() &&
      slug(listingField(html, 'addressLocality') ?? '').toLowerCase() === town.toLowerCase());
  const html = await fetchText(first).catch(() => '');
  let phone = isSame(html) ? formatPhone(listingField(html, 'telephone')) : undefined;
  if (!phone) {
    for (const url of (await findListings(store, town)).filter((item) => item !== first)) {
      const other = await fetchText(url);
      if (!isSame(other)) continue;
      phone = formatPhone(listingField(other, 'telephone'));
      if (phone) break;
    }
  }
  if (phone) {
    store.phone = phone;
    store.phoneFrom = LISTING_NAME;
  }
  const listed = isSame(html) && parseDatedHours(html);
  if (!listed || !store.hours) return;
  store.otherHours = {name: LISTING_NAME, hours: listed.hours, checked: today};
  const special = findSpecialDates(listed.dates, store.hours);
  if (Object.keys(special).length) store.special = special;
}

/** Folds entries that are the same counter into one card. */
function mergeDuplicates(stores) {
  // Confirmed addresses go first, so that they survive a merge.
  const order = ['confirmed', 'corrected', 'unconfirmed'];
  stores.sort((a, b) => order.indexOf(a.address) - order.indexOf(b.address));
  const merged = [];
  const byAddress = new Map();
  for (const store of stores) {
    const number = store.street.match(/\d+/)?.[0] ?? '';
    const key = `${store.postcode}/${number}/` +
        store.street.toLowerCase().replace(/\d.*$/, '').replace(/[^a-z]/g, '');
    const match = (byAddress.get(key) ?? [])
        .find((other) => isSameBusiness(other, store) && !namesOtherTown(store, stores) &&
            !namesOtherTown(other, stores)) ??
        merged.find((other) => other.name === store.name && other.city === store.city &&
            distanceKm(other, store) < SAME_STORE_KM);
    if (!match) {
      merged.push(store);
      byAddress.set(key, [...(byAddress.get(key) ?? []), store]);
      continue;
    }
    match.mergedIds = [...(match.mergedIds ?? []), store.id];
    if (store.name !== match.name && !match.aka.includes(store.name)) {
      match.aka.push(store.name);
    }
    for (const field of ['hours', 'phone', 'email', 'url']) {
      if (!match[field] && store[field]) {
        match[field] = store[field];
        if (field === 'hours') match.hoursFrom = store.hoursFrom;
        if (field === 'phone') match.phoneFrom = store.phoneFrom;
      }
    }
    match.notes = [...new Set([...match.notes, ...store.notes])];
    const research = [...(match.research ?? []), ...(store.research ?? [])];
    if (research.length) match.research = [...new Set(research)];
  }
  return merged;
}

/** True for a name such as "Phone Connect Papendrecht" at a Zevenbergen address. */
function namesOtherTown(store, stores) {
  const last = store.name.split(' ').at(-1).toLowerCase();
  return last !== store.city.toLowerCase() &&
      stores.some((other) => other.city.toLowerCase() === last);
}

async function main() {
  const previous = JSON.parse(await fs.readFile(STORES_FILE, 'utf8'));
  const known = new Map(previous.stores.flatMap(
      (store) => [store.id, ...(store.mergedIds ?? [])].map((id) => [id, store])));
  const listed = JSON.parse(await fetchText(LIST_URL));
  if (!Array.isArray(listed) ||
      listed.length < previous.listed * (1 - MAX_SHRINK)) {
    throw new Error(`The feed lists ${listed?.length} entries; expected about ` +
        `${previous.listed}. Nothing was changed.`);
  }

  const stores = listed.filter((entry) => !isExcluded(entry.Name)).map((entry) => {
    const isPartner = (entry.FilterProperties & PARTNER_FLAG) !== 0;
    const id = (isPartner ? 'p' : 's') + entry.SellingPointId;
    const old = known.get(id) ?? {};
    return {
      id,
      kind: isPartner ? 'partner' : 'shop',
      name: entry.Name.replace(/^Shop /, '').replace(/^"|"$/g, '')
          .replace(/ Regio \d+( B)?$/, '').trim(),
      aka: [],
      street: entry.AddressLine1.trim(),
      ...splitAddressLine(entry.AddressLine2),
      lat: entry.Latitude,
      lon: entry.Longitude,
      url: entry.TShopUrl ?? old.url,
      phone: old.phone,
      phoneFrom: old.phoneFrom,
      email: old.email,
      hours: old.hours ?? null,
      hoursFrom: old.hoursFrom,
      closed: old.closed,
      research: old.research,
      notes: [],
    };
  });
  for (const store of previous.stores.filter((item) => item.id.startsWith('x'))) {
    stores.push({...store, notes: []});
  }

  const problems = [];
  const attempt = (task) => async (store) => {
    try {
      await task(store);
    } catch (error) {
      problems.push(`${store.name}: ${error.message}`);
    }
  };
  await Promise.all([
    forEachLimited(stores, 6, attempt(async (store) => {
      try {
        await verifyAddress(store);
      } catch (error) {
        keepAddress(store, known.get(store.id));
        throw error;
      }
    })),
    forEachLimited(stores.filter((store) => store.url), 8, attempt(async (store) => {
      try {
        await refreshFromPage(store);
      } catch (error) {
        if (error.gone) store.url = undefined;
        throw error;
      }
    })),
  ]);
  // After the addresses, because the postcode has to be right.
  await forEachLimited(stores.filter((store) => store.kind === 'shop'), 4,
      attempt(refreshFromListing));
  const phoneProblems = [];
  await findMissingPhones(stores, known, phoneProblems);
  if (problems.length > stores.length * MAX_FAILED) {
    throw new Error(`${problems.length} checks failed. Nothing was changed.\n${
      problems.slice(0, 10).join('\n')}`);
  }
  for (const store of stores) {
    if (store.hours && Date.now() - Date.parse(store.hoursFrom?.checked) > MAX_HOURS_AGE_MS) {
      store.hours = null;
      store.hoursFrom = undefined;
    }
  }
  // Two shops are not in the feed. They go when their own page goes.
  const present = stores.filter((store) => !store.id.startsWith('x') || store.url);

  const merged = mergeDuplicates(present)
      .sort((a, b) => a.name.localeCompare(b.name, 'nl') || a.id.localeCompare(b.id));
  const output = {updated: today, listed: listed.length, stores: merged};
  // One record per line keeps the diff of a weekly update readable.
  const body = merged.map((store) => JSON.stringify(store)).join(',\n');
  await fs.writeFile(STORES_FILE,
      `{"updated":"${output.updated}","listed":${output.listed},"stores":[\n${body}\n]}\n`);

  // The list of changes ends up in the summary of the workflow run.
  const ids = (list) => new Set(list.flatMap((store) => [store.id, ...(store.mergedIds ?? [])]));
  const [before, after] = [ids(previous.stores), ids(merged)];
  const names = (list, other) => list.filter((store) => !other.has(store.id))
      .map((store) => `${store.name}, ${store.city}`).join('; ') || 'none';
  console.log(`Added: ${names(merged, before)}\nRemoved: ${names(previous.stores, after)}\n`);

  const count = (test) => merged.filter(test).length;
  console.log(JSON.stringify({
    listed: listed.length, cards: merged.length,
    shops: count((s) => s.kind === 'shop'),
    addressConfirmed: count((s) => s.address === 'confirmed'),
    addressCorrected: count((s) => s.address === 'corrected'),
    addressUnconfirmed: count((s) => s.address === 'unconfirmed'),
    hoursCheckedToday: count((s) => s.hoursFrom?.checked === today),
    hoursOlder: count((s) => s.hours && s.hoursFrom?.checked !== today),
    withPhone: count((s) => s.phone), noPhone: count((s) => !s.phone),
    shopsWithoutPhone: merged.filter((s) => s.kind === 'shop' && !s.phone).map((s) => s.name),
    noHours: count((s) => !s.hours),
    incompleteWeek: count((s) => s.hours && DAYS.some((d) => !s.hours[d])),
    invalidPostcode: count((s) => !normalizePostcode(s.postcode)),
  }, null, 2));
  problems.push(...phoneProblems);
  if (problems.length) console.warn(`Could not check:\n${problems.join('\n')}`);
}

await main();
