import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {Places, findPostcode} from '../places.js';
import * as search from '../search.js';
import * as lib from '../scripts/lib.mjs';
import * as phones from '../scripts/phones.mjs';

const data = JSON.parse(
    fs.readFileSync(new URL('../data/stores.json', import.meta.url), 'utf8'));

/** Made-up stores, so that a shop that closes can't break these tests. */
const FIXTURE = [
  ['Belwinkel Alkmaar', 'Noorderkade 1027', '1823CJ', 'Alkmaar'],
  ['Alkmaar', 'Langestraat 33', '1811JB', 'Alkmaar', 'shop'],
  ['Phone House Ermelo', 'Stationsstraat 62', '3851NH', 'Ermelo'],
  ['Telecombinatie Gouda', 'Kleiweg 5', '2801GA', 'Gouda'],
  ['Zwolle', 'Diezerstraat 1', '8011RA', 'Zwolle', 'shop'],
  ['Belwinkel Zwolle', 'Oosterlaan 1', '8011GA', 'Zwolle'],
  ['Telefoonhuis', 'Zwolsestraat 8', '8101AC', 'Raalte'],
  ['Ritel Goes', 'Lange Kerkstraat 2', '4461JH', 'Goes'],
  ['Ritel Tilburg', 'Heuvelstraat 9', '5038AA', 'Tilburg'],
  ['Groningen', 'Herestraat 50', '9711LM', 'Groningen', 'shop'],
].map(([name, street, postcode, city, kind = 'partner']) => (
  {name, street, postcode, city, kind, aka: []}));
const index = search.buildIndex(FIXTURE);
const top = (query) => search.searchText(index, query).matches[0]?.store;

const places = new Places(JSON.parse(
    fs.readFileSync(new URL('../data/places.json', import.meta.url), 'utf8')));

test('finds a postcode anywhere, without the house number', () => {
  assert.deepEqual(findPostcode(' 1012nx 25 '), {area: '1012', zip: '1012 NX'});
  assert.deepEqual(findPostcode('Kalverstraat 25, 1012 NX Amsterdam'), {area: '1012', zip: '1012 NX'});
  assert.deepEqual(findPostcode('1012'), {area: '1012', zip: ''});
  assert.deepEqual(findPostcode('1012 N'), {area: '1012', zip: ''});
  assert.equal(findPostcode('0123AB'), null);
  assert.equal(findPostcode('Langestraat 1012'), null);
});

test('finds towns and postcode areas offline', () => {
  assert.equal(places.area('7571').town, 'Oldenzaal');
  assert.equal(places.area('0000'), null);
  assert.equal(places.town('den haag').town, '\'s-Gravenhage');
  assert.equal(places.town('Hengelo').province, 'Overijssel');
  assert.equal(places.townInside('kalverstraat 25 amsterdam').town, 'Amsterdam');
  assert.equal(places.townInside('Alphen aan den Rijn Julianastraat 3').town, 'Alphen aan den Rijn');
});

test('agrees with the location of almost every store', () => {
  const far = data.stores.filter((store) => {
    const center = places.area(store.postcode.slice(0, 4));
    return !center || search.distanceKm(center, store) > 6;
  });
  assert.ok(far.length <= data.stores.length * .02, far.map((store) => store.name).join());
});

test('writes a week on one line', () => {
  const open = ['10:00-18:00'];
  assert.equal(search.describeWeek({mon: ['13:00-18:00'], tue: open, wed: open, thu: open, fri: open,
    sat: [], sun: null}), 'Mon 13:00-18:00, Tue-Fri 10:00-18:00, Sat closed, Sun unknown');
});

test('finds stores by name, street, synonym, and typo', () => {
  assert.match(top('langestraat alkmaar').street, /^Langestraat/);
  assert.equal(top('phonehouse ermelo').city, 'Ermelo');
  assert.equal(top('telecombinatie goida').city, 'Gouda');
  assert.equal(search.searchText(index, 'xqzv').matches.length, 0);
});

test('combines a store name with a nearby place', () => {
  const split = search.splitNameAndPlace(index, 'Ritel Groningen');
  assert.equal(split.place, 'groningen');
  assert.equal(split.stores.length, 2);
  assert.ok(split.stores.every((store) => /ritel/i.test(store.name + store.aka)));
  assert.equal(search.splitNameAndPlace(index, 'Groningen'), null);
});

test('matches house numbers exactly', () => {
  assert.equal(search.searchText(index, 'langestraat 3 alkmaar').matches.length, 0);
  assert.equal(search.searchText(index, 'langestraat 33 alkmaar').matches.length, 1);
});

test('knows Dutch holidays', () => {
  assert.equal(search.holidayName(new Date('2027-01-01T12:00:00Z')), 'New Year\'s Day');
  assert.equal(search.holidayName(new Date('2027-03-29T12:00:00Z')), 'Easter Monday');
  // The notice has to go by itself at midnight in the Netherlands, in any year.
  assert.equal(search.holidayName(new Date('2027-01-01T22:59:00Z')), 'New Year\'s Day');
  assert.equal(search.holidayName(new Date('2027-01-01T23:01:00Z')), undefined);
  assert.equal(search.holidayName(new Date('2035-03-26T12:00:00Z')), 'Easter Monday');
  assert.equal(search.holidayName(new Date('2041-05-30T12:00:00Z')), 'Ascension Day');
});

test('recognizes the start of a town name', () => {
  assert.equal(search.searchText(index, 'zwol').city, 'Zwolle');
  assert.equal(search.searchText(index, 'ritel').city, '');
});

test('allows one typo, not two', () => {
  assert.ok(search.isOneEditApart('gouda', 'goida'));
  assert.ok(search.isOneEditApart('zwolle', 'zwole'));
  assert.ok(search.isOneEditApart('breda', 'berda'));
  assert.ok(!search.isOneEditApart('gouda', 'goeiea'));
});

test('calculates opening status across breaks and days', () => {
  const hours = {mon: ['09:00-12:00', '13:00-18:00'], tue: [], wed: ['10:00-18:00'],
    thu: null, fri: [], sat: [], sun: []};
  const at = (day, minutes) => search.openingStatus({hours}, {day, minutes, date: '2027-02-01'});
  assert.equal(at(0, 600).until, '12:00');
  assert.deepEqual(at(0, 740), {state: 'closed', opens: '13:00', inDays: 0});
  assert.deepEqual(at(0, 1100), {state: 'closed', opens: '10:00', inDays: 2});
  assert.equal(at(3, 600).state, 'unknown');
  assert.equal(search.openingStatus({closed: true}, {day: 0, minutes: 0}).state, 'gone');
});

const row = (name, km, state) => ({store: {name}, km, status: {state}});

test('starts with the nearest store, and ignores stores far away', () => {
  const rows = [row('Vlaardingen', 1.8, 'open'), row('Spijkenisse', 7, 'closed'),
    row('Rotterdam', 9, 'open'), row('Rijswijk', 13.8, 'closed')];
  const summary = search.summarizeNearby(rows);
  assert.deepEqual([summary.nearest.store.name, summary.closed, summary.total], ['Vlaardingen', 1, 3]);
  const closed = search.summarizeNearby([row('a', 1, 'closed'), row('b', 2, 'unknown'), row('c', 3, 'open')]);
  assert.deepEqual([closed.nearest.store.name, closed.nearestOpen.store.name], ['a', 'c']);
  assert.equal(search.selectNearby([row('a', 1), row('b', 50), row('c', 60), row('d', 70)]).length, 3);
});

test('uses the hours for a date before the regular hours', () => {
  const regular = Object.fromEntries(search.DAYS.map((day) => [day, ['10:00-18:00']]));
  const store = {hours: regular, special: {'2027-01-01': [], '2027-01-02': ['12:00-15:00']}};
  const clock = {day: 4, minutes: 660, date: '2027-01-01'};
  assert.deepEqual(search.openingStatus(store, clock), {state: 'closed', opens: '12:00', inDays: 1});
  assert.equal(search.openingStatus({hours: regular}, clock).state, 'open');
});

test('says on which days a second source differs', () => {
  const week = (fri) => Object.fromEntries(search.DAYS.map((day) => [day, day === 'fri' ? fri : ['10:00-18:00']]));
  assert.equal(search.describeDifferences({hours: week(['09:30-20:00']),
    otherHours: {hours: week(['09:30-20:30'])}}), 'Fri 09:30-20:30');
  assert.equal(search.describeDifferences({hours: week([]), otherHours: {hours: week([])}}), '');
});

test('tells special dates from lasting differences', () => {
  const entry = (date, opens, closes) =>
    `"opens": "${opens}",\n "closes": "${closes}",\n "validFrom": "${date}"`;
  const html = Array.from({length: 14}, (_, i) => {
    const date = `2027-02-${String(i + 1).padStart(2, '0')}`; // 1 February is a Monday.
    return i === 3 ? entry(date, '00:00', '00:00') : entry(date, '10:00', i % 7 === 4 ? '20:30' : '18:00');
  }).join();
  const {dates, hours} = lib.parseDatedHours(html);
  assert.deepEqual([hours.thu, hours.fri], [['10:00-18:00'], ['10:00-20:30']]);
  const regular = {...hours, fri: ['10:00-20:00']};
  assert.deepEqual(lib.findSpecialDates(dates, regular), {'2027-02-04': []});
});

test('uses Dutch time in winter and summer', () => {
  assert.deepEqual(search.dutchClock(new Date('2027-01-01T11:30:00Z')), {day: 4, minutes: 750, date: '2027-01-01'});
  assert.deepEqual(search.dutchClock(new Date('2027-07-01T11:30:00Z')), {day: 3, minutes: 810, date: '2027-07-01'});
});

test('parses schedules, including breaks and typos on the page', () => {
  const week = lib.parseWeek('Maandag Gesloten Dinsdag 9:30 - 12:30 13.00 tot 17.30 uur ' +
      'Woensdag 09:30 17:30 Donderdag 09:30-17:30 Vrijdag 09:30 - 20:00 17:30 - 18:30 ' +
      'Zaterdag 10:00 – 17:00 Zondag Gesloten');
  assert.deepEqual(week.mon, []);
  assert.deepEqual(week.tue, ['09:30-12:30', '13:00-17:30']);
  assert.deepEqual(week.fri, ['09:30-20:00']);
  assert.equal(lib.parseWeek('Maandag 09:00 - 17:00'), null);
});

test('keeps regular hours around a holiday', () => {
  const open = Object.fromEntries(lib.DAYS.map((day) => [day, ['09:00-17:00']]));
  const merged = lib.mergeWeek({...open, fri: [], tue: []}, open, new Date('2027-01-01'));
  assert.deepEqual(merged.fri, ['09:00-17:00']);
  assert.deepEqual(merged.tue, []);
  assert.ok(lib.holidayWeekdays(new Date('2027-03-29')).includes('mon')); // Easter Monday
});

test('formats Dutch phone numbers without repeating digits', () => {
  assert.equal(lib.formatPhone('+31524745045'), '0524-745045');
  assert.equal(lib.formatPhone('020-4082747'), '020-4082747');
  assert.equal(lib.formatPhone('0524-4745045'), undefined);
});

test('published data is complete and has no internal fields', () => {
  const allowed = new Set(['id', 'kind', 'name', 'aka', 'street', 'postcode', 'city',
    'lat', 'lon', 'url', 'phone', 'phoneFrom', 'email', 'hours', 'hoursFrom', 'otherHours', 'special', 'closed', 'research',
    'notes', 'address', 'mergedIds']);
  const ids = new Set();
  for (const store of data.stores) {
    for (const key of Object.keys(store)) assert.ok(allowed.has(key), `${store.id}: ${key}`);
    assert.ok(!ids.has(store.id), `duplicate ${store.id}`);
    ids.add(store.id);
    assert.match(store.postcode, /^[1-9]\d{3}[A-Z]{2}$/);
    assert.ok(store.lat > 50.7 && store.lat < 53.6 && store.lon > 3.3 && store.lon < 7.3, store.id);
    if (store.phone) assert.match(store.phone, /^0\d{1,3}-\d{6,8}$/);
    if (store.url) assert.match(store.url, /^https:\/\//);
    for (const day of Object.values(store.hours ?? {})) {
      for (const span of day ?? []) assert.match(span, /^\d\d:\d\d-\d\d:\d\d$/);
    }
    // The number of a shop must come from a public listing, never from a table.
    if (store.kind === 'shop') {
      assert.ok(!store.email, store.id);
      assert.equal(Boolean(store.phone),
          ['openingstijden.nl', 'OpenStreetMap'].includes(store.phoneFrom), store.id);
    }
  }
  assert.doesNotMatch(JSON.stringify(data),
      /@(odido|t-mobile)\.nl|payglop|moonwalk|plantId|DealerCode/i);
});

test('leaves out MediaMarkt, also in the weekly update', () => {
  for (const name of ['Media Markt Zwolle', 'MediaMarkt Ede', 'Next Level Consultants MediaMarkt']) {
    assert.ok(lib.isExcluded(name), name);
  }
  assert.ok(!lib.isExcluded('Mediamarktplein Telecom'));
  assert.ok(data.stores.every(({name, aka}) => ![name, ...aka].some(lib.isExcluded)));
});

test('reads the number next to the postcode of a partner, and no other', () => {
  const html = '<p>Hoofdkantoor: 020-1234567</p>' + 'x '.repeat(300) +
      '<p>Dorpsstraat 1, 3851 NH Ermelo. Tel: +31 (0)341 55 66 77, KvK 01234567</p>';
  assert.equal(phones.findPhone(html, '3851NH'), '0341-556677');
  assert.equal(phones.findPhone(html, '1011AB'), undefined);
  assert.equal(phones.findPhone('<p>3823ES, Amersfoort Tel: 0334795947</p>', '3823ES'), '033-4795947');
});

test('ignores example numbers of unfinished websites', () => {
  for (const number of ['06-12345678', '020-0000000']) {
    assert.equal(phones.findPhone(`<p>3823 ES Amersfoort ${number}</p>`, '3823ES'), undefined);
  }
  const published = data.stores.map(({phone = ''}) => phone.replace('-', ''));
  assert.ok(published.every((phone) => !phone.includes('12345678')));
});

test('guesses websites from the name of a partner', () => {
  const sites = phones.guessSites({name: 'C.P. Bakker t.h.o.d.n. Optie1', city: 'Brielle'});
  assert.ok(sites.includes('https://optie1.nl/'), sites.join());
  assert.ok(phones.guessSites({name: 'Féju Telecommunicatie B.V', city: 'Udenhout'})
      .includes('https://fejutelecommunicatie.nl/'));
});

test('finds a partner on the store pages of its chain', async () => {
  const pages = {
    'https://www.telecombinatie.nl/winkels':
      '<a href="/winkel/telecombinatie-malden">Malden</a><a href="/winkel/tc-ede">Ede</a>',
    'https://www.telecombinatie.nl/winkel/telecombinatie-malden': 'Kerkplein 4 6581 AB Malden Tel: 0247370520',
  };
  const empty = '<a href="/winkels/x">x</a><a href="/winkel/x">x</a><a href="/over-ons/winkels/x">x</a>';
  const getPage = async (url) => ({html: pages[url] ?? empty, url});
  const store = {name: 'Jansen Retail', street: 'Kerkplein 4', city: 'Malden', postcode: '6581AB'};
  assert.equal((await phones.findPartnerPhone(store, getPage)).phone, '024-7370520');
  assert.equal(await phones.findPartnerPhone({...store, street: 'Kerkplein 6'}, getPage), null);
});

test('matches OpenStreetMap by address and name', () => {
  const at = (name, phone) => (
    {tags: {name, phone, 'addr:postcode': '4461 JH', 'addr:housenumber': '2a'}});
  const store = {kind: 'partner', name: 'Digipas B.V.', street: 'Markt 2', postcode: '4461JH', city: 'Goes'};
  const match = (...elements) => phones.matchOpenStreetMap([store], elements).get(store);
  assert.equal(match(at('Bakker', '+31 113 111 111'), at('Digipas', '+31 113 216 025')), '0113-216025');
  assert.equal(match(at('Goes Telecom', '+31 113 111 111')), undefined);
});
