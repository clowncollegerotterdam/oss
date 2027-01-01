/** Store finder page: loads the store list, runs searches, renders cards. */
import {
  DAYS, areaCenter, buildIndex, distanceKm, dutchClock, holidayName,
  openingStatus, parseQuery, searchText, splitNameAndPlace,
} from './search.js';

const PAGE_SIZE = 10;
const MAX_SUGGESTIONS = 7;
const CLOSING_SOON_MINUTES = 45;
const GEOCODE_TIMEOUT_MS = 8000;
const REFRESH_MS = 60_000;
const PDOK_URL = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday',
  'Saturday', 'Sunday'];
const STATE_ORDER = {open: 0, unknown: 1, closed: 2, gone: 3};

const byId = (id) => document.getElementById(id);
const ui = {
  form: byId('search'), query: byId('query'), list: byId('suggestions'),
  locate: byId('locate'), openNow: byId('open-now'), hasHours: byId('has-hours'),
  kind: byId('kind'), sort: byId('sort'), status: byId('status'),
  results: byId('results'), more: byId('more'), totals: byId('totals'),
  holiday: byId('holiday'),
};

let stores = [];
let index = [];
let updated = '';
/** The current result set, before filters: a place, or a list of matches. */
let current = null;
let shown = PAGE_SIZE;
let activeOption = -1;
/** Increases per search so that a slow, older answer is ignored. */
let searchId = 0;

/** Creates an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null));
  return node;
}

/** Creates a link, or plain text if the address is not one we expect. */
function link(href, text, newTab = true) {
  if (!/^(https:\/\/|tel:\+?\d|mailto:[^?&]+$)/.test(href)) return el('span', {textContent: text});
  const props = {href, textContent: text};
  if (newTab) Object.assign(props, {target: '_blank', rel: 'noopener noreferrer'});
  return el('a', props);
}

function formatDate(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB',
      {day: 'numeric', month: 'short', year: 'numeric'});
}

function formatDistance(km) {
  return km < 1 ? `${Math.round(km * 100) * 10} m` : `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

function describeStatus(status, clock) {
  if (status.state === 'open' && holidayName(new Date())) {
    return {style: 'unknown', text: `Normally open until ${status.until}. Call to check`};
  }
  switch (status.state) {
    case 'open':
      return status.minutesLeft <= CLOSING_SOON_MINUTES ?
        {style: 'soon', text: `Closes in ${status.minutesLeft} min (${status.until})`} :
        {style: 'open', text: `Open until ${status.until}`};
    case 'closed': {
      if (!status.opens) return {style: 'closed', text: 'Closed'};
      const day = status.inDays === 0 ? '' : status.inDays === 1 ? 'tomorrow ' :
        `${DAY_NAMES[(clock.day + status.inDays) % 7]} `;
      return {style: 'closed', text: `Closed. Opens ${day}at ${status.opens}`};
    }
    case 'gone':
      return {style: 'gone', text: 'Reported as permanently closed'};
    default:
      return {style: 'unknown', text: 'Hours not published. Call before you visit'};
  }
}

function hoursTable(store, clock) {
  const body = el('tbody');
  DAYS.forEach((day, i) => {
    const spans = store.hours[day];
    const text = !spans ? 'Unknown' :
      spans.length ? spans.join(', ').replaceAll('-', ' – ') : 'Closed';
    const row = el('tr', {className: i === clock.day ? 'today' : ''},
        el('th', {scope: 'row', textContent: DAY_NAMES[i]}), el('td', {textContent: text}));
    if (i === clock.day) row.setAttribute('aria-current', 'date');
    body.append(row);
  });
  return el('details', {}, el('summary', {textContent: 'Opening hours'}), el('table', {}, body));
}

function renderCard({store, km, status}, clock) {
  const address = `${store.street}, ${store.postcode.slice(0, 4)} ` +
      `${store.postcode.slice(4)} ${store.city}`;
  const {style, text} = describeStatus(status, clock);
  const mapQuery = encodeURIComponent(`${store.name}, ${address}`);
  const links = el('p', {className: 'links wide'},
      link(`https://www.google.com/maps/dir/?api=1&destination=${mapQuery}`, 'Directions'));
  if (store.phone) {
    links.append(link(`tel:+31${store.phone.replace(/\D/g, '').slice(1)}`, store.phone, false));
  }
  if (store.email) links.append(link(`mailto:${store.email}`, store.email, false));
  if (store.url) links.append(link(store.url, 'Store page'));

  const card = el('li', {className: 'card'},
      el('h2', {textContent: store.name}),
      el('p', {className: 'distance', textContent: km === null ? '' : formatDistance(km)}),
      el('p', {textContent: address}),
      el('p', {className: 'kind', textContent: store.kind === 'shop' ? 'Odido shop' : 'Partner'}),
      el('p', {className: `state wide ${style}`, textContent: text}), links);
  if (store.hours) card.append(hoursTable(store, clock));
  const notes = [...(store.research ?? []), ...store.notes];
  if (store.aka.length) notes.unshift(`Also listed as ${store.aka.join(', ')}.`);
  if (store.address === 'unconfirmed') {
    notes.push('The address register has no exact match for this address.');
  }
  for (const note of notes) card.append(el('p', {className: 'note wide', textContent: note}));
  if (store.hoursFrom) {
    card.append(el('p', {
      className: 'source wide',
      textContent: `Hours from ${store.hoursFrom.name}, checked ${formatDate(store.hoursFrom.checked)}`,
    }));
  }
  return card;
}

/** Warns on holidays, because the list only has regular hours. */
function renderHoliday() {
  const holiday = holidayName(new Date());
  ui.holiday.hidden = !holiday;
  ui.holiday.textContent =
    `Today is ${holiday}. These are regular hours, so call the store before you visit.`;
}

/** Applies the filters and sort order to the current search, then draws it. */
function render() {
  renderHoliday();
  if (!current) return;
  const clock = dutchClock(new Date());
  const candidates = current.matches ?? stores;
  const rows = candidates
      .filter((store) => !ui.kind.value || store.kind === ui.kind.value)
      .map((store) => ({
        store, status: openingStatus(store, clock),
        km: current.point ? distanceKm(current.point, store) : null,
      }))
      .filter((row) => !ui.openNow.checked || row.status.state === 'open')
      .filter((row) => !ui.hasHours.checked || row.store.hours);
  if (current.point) {
    const nearest = (a, b) => a.km - b.km;
    rows.sort(nearest);
    if (ui.sort.value === 'smart') {
      // "Open first" only makes sense among the stores a customer would go to.
      const nearby = rows.splice(0, PAGE_SIZE);
      nearby.sort((a, b) =>
        STATE_ORDER[a.status.state] - STATE_ORDER[b.status.state] || nearest(a, b));
      rows.unshift(...nearby);
    }
  }
  const expanded = new Set([...ui.results.querySelectorAll('details[open]')]
      .map((node) => node.closest('li').dataset.id));
  ui.results.replaceChildren(...rows.slice(0, shown).map((row) => {
    const card = renderCard(row, clock);
    card.dataset.id = row.store.id;
    if (expanded.has(row.store.id)) card.querySelector('details').open = true;
    return card;
  }));
  ui.more.hidden = rows.length <= shown;
  const count = `${rows.length} ${rows.length === 1 ? 'store' : 'stores'}`;
  ui.status.textContent = !rows.length ?
    'No stores match. Clear a filter or try another search.' :
    current.point ? `${count}, measured from ${current.label} in a straight line` :
    `${count} matching “${current.label}”`;
}

function show(result) {
  current = result;
  shown = PAGE_SIZE;
  render();
}

/** Looks up an address, postcode, or place in the national register. */
async function geocode(query, types) {
  const params = new URLSearchParams({
    q: query, rows: '1', fl: 'weergavenaam,centroide_ll,type,score',
    fq: `type:(${types.join(' OR ')})`,
  });
  const response = await fetch(`${PDOK_URL}?${params}`,
      {signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS), credentials: 'omit'});
  if (!response.ok) throw new Error(`PDOK answered ${response.status}`);
  const doc = (await response.json()).response?.docs?.[0];
  const point = /POINT\(([\d.]+) ([\d.]+)\)/.exec(doc?.centroide_ll ?? '');
  return point && {
    lon: Number(point[1]),
    lat: Number(point[2]),
    // "Zwolle, Zwolle, Overijssel" names the town and the municipality.
    label: [...new Set(doc.weergavenaam.split(', '))].join(', '),
  };
}

async function geocodeOrNull(query, types) {
  try {
    return await geocode(query, types);
  } catch {
    return null;
  }
}

/** Runs a search and keeps it in the address bar so it can be shared. */
async function search(raw) {
  const id = ++searchId;
  const query = raw.trim();
  closeSuggestions();
  const parsed = parseQuery(query);
  if (parsed.type === 'empty') {
    current = null;
    ui.results.replaceChildren();
    ui.more.hidden = true;
    ui.status.textContent = 'Enter a postcode, address, place, or store name.';
    return;
  }
  history.replaceState(null, '', `#q=${encodeURIComponent(query)}`);
  ui.status.textContent = 'Searching…';

  let place = null;
  if (parsed.type === 'text') {
    const {matches, cityOnly} = searchText(index, query);
    const hasHouseNumber = /\d/.test(query);
    if (matches.length && !cityOnly) {
      show({matches: matches.map((match) => match.store), label: query});
      return;
    }
    const split = matches.length ? null : splitNameAndPlace(index, query);
    if (split) {
      place = await geocodeOrNull(split.place, ['woonplaats']);
      if (id !== searchId) return;
      if (place) {
        show({matches: split.stores, point: place, label: place.label});
        return;
      }
    }
    place = await geocodeOrNull(query, cityOnly && !hasHouseNumber ?
      ['woonplaats'] : ['adres', 'weg', 'postcode', 'woonplaats']);
    if (id !== searchId) return;
    if (!place && matches.length) {
      show({matches: matches.map((match) => match.store), label: query});
      return;
    }
  } else {
    const pretty = `${parsed.postcode} ${parsed.number ?? ''}`.trim();
    if (parsed.type === 'postcode') {
      place = await geocodeOrNull(pretty, [parsed.number ? 'adres' : 'postcode']) ??
          await geocodeOrNull(parsed.postcode, ['postcode']);
      if (id !== searchId) return;
    }
    const center = place ?? areaCenter(stores, parsed.postcode.slice(0, 4));
    place = center && {label: `the ${parsed.postcode.slice(0, 4)} area`, ...center};
  }
  if (place) {
    show({point: place, label: place.label});
  } else {
    show({matches: [], label: query});
    ui.status.textContent =
      `Nothing found for “${query}”. Check the spelling or try a postcode.`;
  }
}

function closeSuggestions() {
  ui.list.hidden = true;
  ui.list.replaceChildren();
  ui.query.setAttribute('aria-expanded', 'false');
  ui.query.removeAttribute('aria-activedescendant');
  activeOption = -1;
}

/** Suggests places and stores while typing. This never leaves the browser. */
function suggest() {
  const query = ui.query.value;
  closeSuggestions();
  if (query.trim().length < 2 || parseQuery(query).type !== 'text') return;
  const {matches} = searchText(index, query);
  const cities = [...new Set(matches.filter((match) => match.isCity)
      .map((match) => match.store.city))].slice(0, 3);
  const options = [
    ...cities.map((city) => ({value: city, detail: 'place'})),
    ...matches.filter((match) => !match.isCity).slice(0, MAX_SUGGESTIONS - cities.length)
        .map(({store}) => ({
          value: store.name, detail: `${store.street}, ${store.city}`, store,
        })),
  ];
  if (!options.length) return;
  ui.list.replaceChildren(...options.map((option, i) => {
    const item = el('li', {id: `option-${i}`, role: 'option'},
        `${option.value} `, el('small', {textContent: option.detail}));
    item.setAttribute('aria-selected', 'false');
    // mousedown fires before the input loses focus, so the list still exists.
    item.addEventListener('mousedown', (event) => {
      event.preventDefault();
      choose(option);
    });
    item.choose = () => choose(option);
    return item;
  }));
  ui.list.hidden = false;
  ui.query.setAttribute('aria-expanded', 'true');
}

function choose({value, store}) {
  ui.query.value = value;
  if (!store) {
    search(value);
    return;
  }
  searchId++;
  closeSuggestions();
  show({matches: [store], label: store.name});
}

function moveOption(step) {
  const items = [...ui.list.children];
  if (!items.length) return;
  items[activeOption]?.setAttribute('aria-selected', 'false');
  activeOption = (activeOption + step + items.length) % items.length;
  items[activeOption].setAttribute('aria-selected', 'true');
  ui.query.setAttribute('aria-activedescendant', items[activeOption].id);
}

function locate() {
  const id = ++searchId;
  ui.status.textContent = 'Finding your location…';
  navigator.geolocation.getCurrentPosition(({coords}) => {
    if (id !== searchId) return;
    show({point: {lat: coords.latitude, lon: coords.longitude}, label: 'your location'});
  }, () => {
    ui.status.textContent =
      'Your browser did not share a location. Enter a postcode instead.';
  }, {timeout: GEOCODE_TIMEOUT_MS, maximumAge: REFRESH_MS});
}

function searchFromHash() {
  const query = new URLSearchParams(location.hash.slice(1)).get('q');
  if (!query) return;
  ui.query.value = query.slice(0, 120);
  search(ui.query.value);
}

function bindEvents() {
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const active = ui.list.children[activeOption];
    if (active) active.choose();
    else search(ui.query.value);
  });
  ui.query.addEventListener('input', suggest);
  ui.query.addEventListener('blur', closeSuggestions);
  ui.query.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveOption(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Escape' && !ui.list.hidden) {
      event.preventDefault(); // Chrome would clear the whole query.
      closeSuggestions();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.target.matches('input, select')) return;
    event.preventDefault();
    ui.query.select();
  });
  for (const control of [ui.openNow, ui.hasHours, ui.kind, ui.sort]) {
    control.addEventListener('change', render);
  }
  ui.locate.addEventListener('click', locate);
  ui.more.addEventListener('click', () => {
    shown += PAGE_SIZE;
    render();
  });
  addEventListener('hashchange', searchFromHash);
  setInterval(render, REFRESH_MS);
}

async function main() {
  try {
    const response = await fetch('data/stores.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    ({stores, updated} = await response.json());
  } catch (error) {
    ui.totals.textContent = '';
    ui.status.textContent = 'The store list did not load. Refresh the page to try again.';
    console.error(error);
    return;
  }
  index = buildIndex(stores);
  const shops = stores.filter((store) => store.kind === 'shop').length;
  ui.totals.textContent = `${shops} Odido shops and ${stores.length - shops} partner ` +
      `locations. List checked ${formatDate(updated)}.`;
  renderHoliday();
  bindEvents();
  searchFromHash();
  if (!location.hash) ui.query.focus();
}

main();
