/**
 * Finds the phone number of a partner that a public page prints.
 *
 * It tries the store pages of the chain first, then the website of the partner,
 * and then OpenStreetMap. The feed of odido.nl has no websites, so this tries
 * the domain names that fit the name of the partner. A page only counts if it
 * also has the postcode of the partner, so that a company with a similar name
 * can't slip in.
 */
import {formatPhone, htmlToText} from './lib.mjs';

/** Chains with a page for each store. The address of a page contains the town. */
const CHAINS = [
  {list: 'https://www.phonehouse.nl/winkels', path: '/winkels/'},
  {list: 'https://www.telecombinatie.nl/winkels', path: '/winkel/'},
  {list: 'https://www.welcombij.nl/winkels', path: '/winkel/'},
  {list: 'https://www.ritel.nl/over-ons/winkels', path: '/over-ons/winkels/'},
];
const MAX_CHAIN_PAGES = 8;
/** The everyday names that chains use for these towns. */
const TOWN_NAMES = {'\'s-Gravenhage': 'Den Haag', '\'s-Hertogenbosch': 'Den Bosch'};
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
/** Words that many companies share. */
const COMMON_RE = /^(telecom|telefoon|gsm|shop|phone|the|ict|services?|nederland|computers?|mobile|solutions|repair|systems|groep)$/;

/** Words that companies leave out of their domain name. */
const LEGAL_RE = /\b(b\.?\s?v\.?|v\.?o\.?f\.?|u\.?\s?a\.?|holding|t\.?h\.?o\.?d\.?n\.?)(?=\s|$)/gi;
const MAX_CONTACT_PAGES = 3;
/** How far from the postcode a number can be, in characters of visible text. */
const MAX_DISTANCE = 400;
/** Examples that unfinished websites still have, such as 06-12345678 and 020-0000000. */
const EXAMPLE_RE = /1234567|(\d)\1{5}/;
const PHONE_RE = /(?<![\d-])(?:(?:\+|00)31[\s.-]*(?:\(0\)[\s.-]*)?|\(?0)[1-9](?:[\s().-]*\d){8}(?!\d)/g;

const plain = (text) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/&/g, ' ').replace(/[^a-z0-9@\s-]+/g, '').trim();

/** Lists the websites that a company with this name probably has. */
export function guessSites({name, city}) {
  const clean = name.replace(/\(.*?\)/g, ' ').replace(LEGAL_RE, ' ');
  // "C.P. Bakker t.h.o.d.n. Optie1" does business under both names.
  const names = [clean, ...name.split(/t\.?h\.?o\.?d\.?n\.?/i)].map((text) =>
    plain(text.replace(LEGAL_RE, ' ')).split(/[\s-]+/).filter(Boolean));
  const town = plain(city).replace(/[\s-]+/g, '');
  const hosts = new Set();
  for (const words of names) {
    const withoutTown = words.filter((word) => word !== town);
    for (const list of [words, withoutTown, words.slice(0, 2)]) {
      if (!list.length || list.join('').length < 4) continue;
      for (const glue of ['', '-']) hosts.add(`${list.join(glue).replaceAll('@', 'at')}.nl`);
    }
    if (withoutTown.length) hosts.add(`${withoutTown.join('')}.com`);
    if (words[0]?.length > 4) hosts.add(`${words[0].replaceAll('@', 'at')}.nl`);
  }
  return [...hosts].filter((host) => /^[a-z0-9][a-z0-9-]*\.[a-z]+$/.test(host))
      .map((host) => `https://${host}/`);
}

/**
 * Reads the number closest to the postcode, or returns undefined. With a house
 * number, that has to stand right before the postcode.
 */
export function findPhone(html, postcode, houseNumber) {
  const text = htmlToText(html);
  const place = new RegExp(`${postcode.slice(0, 4)}\\s?${postcode.slice(4)}`, 'i').exec(text);
  if (!place) return undefined;
  const address = text.slice(Math.max(0, place.index - 30), place.index);
  if (houseNumber && !new RegExp(`(?<!\\d)${houseNumber}(?!\\d)`).test(address)) return undefined;
  const numbers = [...text.matchAll(PHONE_RE)].map((match) => (
    {phone: formatPhone(match[0].replace('(0)', '')), away: Math.abs(match.index - place.index)}));
  return numbers.filter(({phone, away}) => phone && away <= MAX_DISTANCE &&
      !EXAMPLE_RE.test(phone.replace('-', '')))
      .sort((a, b) => a.away - b.away)[0]?.phone;
}

/** Lists the contact pages that a home page links to, on the same website. */
export function contactPages(html, base) {
  const links = [...html.matchAll(/href=["']([^"'#?]+)["']/gi)].map(([, href]) => href)
      .filter((href) => /contact|vestiging|winkel|over-?ons/i.test(href))
      .flatMap((href) => URL.canParse(href, base) ? [new URL(href, base)] : [])
      .filter(({host, protocol}) => protocol === 'https:' && host === new URL(base).host)
      .map(({href}) => href);
  return [...new Set(links)].sort((a, b) => /contact/i.test(b) - /contact/i.test(a))
      .slice(0, MAX_CONTACT_PAGES);
}

/**
 * Looks for a partner on the store pages of the chains. Many partners are in the
 * feed with the name of their company, so this reads every chain in their town.
 */
async function findOnChains(store, getPage) {
  const towns = [store.city, TOWN_NAMES[store.city] ?? store.city]
      .map((town) => plain(town).replace(/\s+/g, '-'));
  const number = /\d+/.exec(store.street)?.[0];
  for (const {list, path} of CHAINS) {
    const {html} = await getPage(list);
    const pages = [...new Set([...html.matchAll(/href="([^"#?]+)"/g)].map(([, href]) => href)
        .filter((href) => href.includes(path)))];
    // Without store pages, the site changed, and that must not look like "no number".
    if (!pages.length) throw new Error(`No stores on ${list}`);
    for (const href of pages.filter((item) => towns.some((town) => item.includes(town)))
        .slice(0, MAX_CHAIN_PAGES)) {
      const page = await getPage(new URL(href, list).href);
      const phone = findPhone(page.html, store.postcode, number);
      if (phone) return {phone, url: page.url};
    }
  }
  return null;
}

/** Looks for a partner on the websites that it might have. */
async function findOnOwnSite(store, getPage) {
  for (const site of guessSites(store)) {
    const home = await getPage(site).catch(() => null);
    if (!home) continue;
    const pages = contactPages(home.html, home.url);
    for (const url of [null, ...pages]) {
      const page = url ? await getPage(url).catch(() => null) : home;
      const phone = page && findPhone(page.html, store.postcode);
      if (phone) return {phone, url: page.url};
    }
  }
  return null;
}

/**
 * Looks for the phone number of a partner.
 * @param {function(string): !Promise<{html: string, url: string}>} getPage
 * @return {!Promise<?{phone: string, url: string}>}
 */
export async function findPartnerPhone(store, getPage) {
  let failure = null;
  const onChain = await findOnChains(store, getPage).catch((error) => {
    failure = error;
  });
  const found = onChain ?? await findOnOwnSite(store, getPage);
  if (!found && failure) throw failure;
  return found;
}

/** True if two names share a word that says which company it is. */
function sharesName(a, b, city) {
  const words = (text) => plain(text).split(/[\s-]+/)
      .filter((word) => word.length > 2 && !COMMON_RE.test(word) && word !== plain(city));
  const other = new Set(words(b));
  const isSame = plain(a).replace(/\W/g, '') === plain(b).replace(/\W/g, '');
  return isSame || words(a).some((word) => other.has(word));
}

/** Matches stores to places on OpenStreetMap by address and name. */
export function matchOpenStreetMap(stores, elements) {
  const found = new Map();
  for (const store of stores) {
    const number = /\d+/.exec(store.street)?.[0];
    const match = elements.find(({tags}) =>
      tags['addr:postcode']?.replace(/\s/g, '').toUpperCase() === store.postcode &&
      /\d+/.exec(tags['addr:housenumber'] ?? '')?.[0] === number &&
      sharesName(store.kind === 'shop' ? 'Odido' : store.name, tags.name ?? '', store.city));
    const phone = match && formatPhone((match.tags.phone ?? match.tags['contact:phone'])
        .split(';')[0].replace('(0)', ''));
    if (phone) found.set(store, phone);
  }
  return found;
}

/** Writes the question to OpenStreetMap: what has a phone number at these postcodes? */
export function openStreetMapUrl(stores) {
  const zips = [...new Set(stores.map(({postcode}) =>
    `${postcode.slice(0, 4)} ?${postcode.slice(4)}`))].join('|');
  const query = '[out:json][timeout:60];area["ISO3166-1"="NL"][admin_level=2]->.nl;(' +
      ['phone', 'contact:phone'].map((key) =>
        `nwr(area.nl)["${key}"]["name"]["addr:postcode"~"^(${zips})$"];`).join('') + ');out tags;';
  return `${OVERPASS_URL}?data=${encodeURIComponent(query)}`;
}
