import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {Places, findPostcode} from '../places.js';
import * as search from '../search.js';
import * as lib from '../scripts/lib.mjs';

const data = JSON.parse(
    fs.readFileSync(new URL('../data/stores.json', import.meta.url), 'utf8'));
const index = search.buildIndex(data.stores);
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
  assert.equal(places.suggest('zwo')[0].town, 'Zwolle');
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
    sat: [], sun: null}), 'Mon 13:00–18:00, Tue–Fri 10:00–18:00, Sat closed, Sun unknown');
});

test('finds stores by name, street, synonym, and typo', () => {
  assert.equal(top('mediamarkt alkmaar').name, 'Media Markt Alkmaar');
  assert.match(top('langestraat alkmaar').street, /^Langestraat/);
  assert.equal(top('phonehouse ermelo').city, 'Ermelo');
  assert.equal(top('telecombinatie goida').city, 'Gouda');
  assert.equal(search.searchText(index, 'xqzv').matches.length, 0);
});

test('combines a store name with a nearby place', () => {
  const split = search.splitNameAndPlace(index, 'Ritel Groningen');
  assert.equal(split.place, 'groningen');
  assert.ok(split.stores.length > 5);
  assert.ok(split.stores.every((store) => /ritel/i.test(store.name + store.aka)));
  assert.equal(search.splitNameAndPlace(index, 'Groningen'), null);
});

test('matches house numbers exactly', () => {
  assert.equal(search.searchText(index, 'langestraat 3 alkmaar').matches.length, 0);
  assert.equal(search.searchText(index, 'langestraat 33 alkmaar').matches.length, 1);
});

test('knows Dutch holidays', () => {
  assert.equal(search.holidayName(new Date('2027-01-01T12:00:00Z')), 'New Year’s Day');
  assert.equal(search.holidayName(new Date('2027-03-29T12:00:00Z')), 'Easter Monday');
  assert.equal(search.holidayName(new Date('2027-01-05T12:00:00Z')), undefined);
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
  const at = (day, minutes) => search.openingStatus({hours}, {day, minutes});
  assert.equal(at(0, 600).until, '12:00');
  assert.deepEqual(at(0, 740), {state: 'closed', opens: '13:00', inDays: 0});
  assert.deepEqual(at(0, 1100), {state: 'closed', opens: '10:00', inDays: 2});
  assert.equal(at(3, 600).state, 'unknown');
  assert.equal(search.openingStatus({closed: true}, {day: 0, minutes: 0}).state, 'gone');
});

test('uses Dutch time in winter and summer', () => {
  assert.deepEqual(search.dutchClock(new Date('2027-01-01T11:30:00Z')), {day: 4, minutes: 750});
  assert.deepEqual(search.dutchClock(new Date('2027-07-01T11:30:00Z')), {day: 3, minutes: 810});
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
    'lat', 'lon', 'url', 'phone', 'email', 'hours', 'hoursFrom', 'closed', 'research',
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
    if (store.kind === 'shop') assert.ok(!store.email && !store.phone, store.id);
  }
  assert.doesNotMatch(JSON.stringify(data),
      /@(odido|t-mobile)\.nl|payglop|moonwalk|plantId|DealerCode/i);
});
