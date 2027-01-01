/** Store searcher page: searches while you type, and draws the results. */
import {Places, findPostcode} from './places.js';
import {
  buildIndex, describeDifferences, describeWeek, distanceKm, dutchClock, holidayName,
  openingStatus, searchText,
  selectNearby, splitNameAndPlace, summarizeNearby,
} from './search.js';

const PAGE_SIZE = 10;
const TYPING_PAUSE_MS = 120;
const LOOKUP_PAUSE_MS = 300;
const CLOSING_SOON_MINUTES = 45;
const TIMEOUT_MS = 8000;
const REFRESH_MS = 60_000;
const COPIED_MS = 2000;
const DAY_MS = 86_400_000;
/** Hours that nobody could check for this long get a warning. */
const OLD_HOURS_MS = 180 * DAY_MS;
const PDOK_URL = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday',
  'Saturday', 'Sunday'];
const STATE_ORDER = {open: 0, unknown: 1, closed: 2, gone: 3};

const byId = (id) => document.getElementById(id);
const filters = {kind: 'shop', sort: 'smart', openNow: false};
/** Exact postcode locations, so that no postcode is looked up twice. */
const postcodes = new Map();

let stores = [];
let index = [];
let places = null;
/** The current result set, before filters: a place, a list of matches, or both. */
let current = null;
let shown = PAGE_SIZE;
/** Increases per search so that a slow, older answer is ignored. */
let searchId = 0;

/** Creates an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

/** Creates a link, or plain text if the address is not one we expect. */
function link(href, text) {
  if (!/^(https:\/\/|tel:\+?\d|mailto:[^?&]+$)/.test(href)) return el('span', {textContent: text});
  const props = {href, textContent: text, className: 'text-button'};
  if (href.startsWith('https:')) {
    Object.assign(props, {target: '_blank', rel: 'noopener noreferrer'});
  }
  return el('a', props);
}

function formatDate(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US',
      {day: 'numeric', month: 'short', year: 'numeric'});
}

function formatDistance(km) {
  return km < 1 ? `${Math.round(km * 10) * 100}\u00a0m` : `${km.toFixed(km < 10 ? 1 : 0)}\u00a0km`;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const COPY_ICON = 'M16 1H4a2 2 0 0 0-2 2v14h2V3h12zm3 4H8a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h11a2 2 0 0 0 ' +
    '2-2V7a2 2 0 0 0-2-2m0 16H8V7h11z';

/** Shows a phone number with a button that copies it, and says so. */
function renderPhone(store) {
  const icon = document.createElementNS(SVG_NS, 'svg');
  const path = document.createElementNS(SVG_NS, 'path');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', COPY_ICON);
  icon.append(path);
  const text = el('span', {textContent: 'Copy number'});
  const button = el('button', {type: 'button', className: 'tonal-button copy'}, icon, text);
  button.setAttribute('aria-label', `Copy number ${store.phone}`);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(store.phone);
      text.textContent = 'Copied';
    } catch {
      text.textContent = 'Copy failed';
    }
    byId('copied').textContent = text.textContent;
    setTimeout(() => {
      text.textContent = 'Copy number';
      byId('copied').textContent = '';
    }, COPIED_MS);
  });
  return el('p', {className: 'contact wide'}, el('b', {textContent: store.phone}), button,
      store.phoneFrom && el('span', {className: 'body-medium muted',
        textContent: `Listed on ${store.phoneFrom}`}));
}

/** Writes when a closed store opens, such as "tomorrow at 10:00". */
function describeOpening(status, clock) {
  const day = status.inDays === 0 ? '' : status.inDays === 1 ? 'tomorrow ' :
    `${DAY_NAMES[(clock.day + status.inDays) % 7]} `;
  const holiday = holidayName(new Date(Date.now() + status.inDays * DAY_MS));
  return `${day}at ${status.opens}${holiday ? `, but that is ${holiday}, so call first` : ''}`;
}

/** Official shops are called "Rotterdam Lijnbaan" in the source. */
const displayName = (store) => store.kind === 'shop' ? `Odido ${store.name}` : store.name;

function describeStatus(status, clock) {
  if (status.state === 'open' && holidayName(new Date())) {
    return {style: 'unknown', text: `Normally open until ${status.until}. Call to check.`};
  }
  switch (status.state) {
    case 'open':
      return status.minutesLeft <= CLOSING_SOON_MINUTES ?
        {style: 'soon', text: `Closes in ${status.minutesLeft}\u00a0min, at ${status.until}`} :
        {style: 'open', text: `Open until ${status.until}`};
    case 'closed': {
      if (!status.opens) return {style: 'closed', text: 'Closed'};
      return {style: 'closed', text: `Closed. Opens ${describeOpening(status, clock)}.`};
    }
    case 'gone':
      return {style: 'gone', text: 'Reported as permanently closed'};
    default:
      return {style: 'unknown', text: 'Hours not published. Call before you visit.'};
  }
}

function renderCard({store, km, status}, clock) {
  const address = `${store.street}, ${store.postcode.slice(0, 4)} ` +
      `${store.postcode.slice(4)} ${store.city}`;
  const {style, text} = describeStatus(status, clock);
  const place = encodeURIComponent(`${store.name}, ${address}`);
  const differences = describeDifferences(store);
  const special = Object.entries(store.special ?? {}).filter(([date]) => date >= clock.date)
      .map(([date, spans]) => `${formatDate(date)}: ${spans.join(' and ') || 'closed'}`).join(', ');
  const notes = [...(store.research ?? []), ...store.notes];
  if (store.aka.length) notes.unshift(`Also listed as ${new Intl.ListFormat('en-US').format(store.aka)}.`);
  if (store.address === 'unconfirmed') {
    notes.push('The address register has no exact match for this address.');
  }
  const isOld = store.hoursFrom &&
      Date.now() - Date.parse(store.hoursFrom.checked) > OLD_HOURS_MS;
  return el('li', {className: `card ${store.kind}`},
      el('p', {className: 'kind label-large', textContent:
        store.kind === 'shop' ? 'Official Odido shop' : 'Partner store'}),
      el('p', {className: 'title-medium end', textContent: km === null ? '' : formatDistance(km)}),
      el('h2', {className: 'title-medium wide', textContent: displayName(store)}),
      el('p', {className: 'body-medium wide', textContent: address}),
      el('p', {className: `state label-large wide ${style}`, textContent: text}),
      store.kind === 'partner' && el('p', {className: 'call-first body-medium wide'},
          el('b', {textContent: 'Call first. '}),
          'Ask if this partner can help, because it can\'t do everything that an Odido shop can.' +
              (store.phone ? '' : ' Google Maps might have the phone number.')),
      store.phone && renderPhone(store),
      store.hours && el('p', {className: 'hours body-medium wide',
        textContent: describeWeek(store.hours)}),
      ...notes.map((note) => el('p', {className: 'body-medium muted wide', textContent: note})),
      special && el('p', {className: 'body-medium special wide', textContent:
        `Other hours on ${special}`}),
      differences && el('p', {className: 'body-medium special wide', textContent:
        `${store.otherHours.name} lists other hours: ${differences}. Call if it matters.`}),
      store.hoursFrom && el('p', {className: 'body-medium muted wide', textContent:
        `Hours from ${store.hoursFrom.name}, checked ${formatDate(store.hoursFrom.checked)}` +
            (store.otherHours && !differences ? `. ${store.otherHours.name} lists the same` : '') +
            (isOld ? '. They might be out of date, so call first.' : '')}),
      el('p', {className: 'links wide'},
          link(`https://www.google.com/maps/search/?api=1&query=${place}`, 'Google Maps'),
          store.phone && link(`tel:+31${store.phone.replace(/\D/g, '').slice(1)}`, 'Call'),
          store.email && link(`mailto:${store.email}`, store.email),
          store.url && link(store.url, 'Store page')));
}

/** Says first whether the nearest store is open, and then what else is near. */
function renderNearby(rows, clock) {
  const isShown = Boolean(current?.point && rows.length);
  byId('nearby').hidden = !isShown;
  if (!isShown) return;
  const {nearest, nearestOpen, closed, total} = summarizeNearby(rows);
  const describe = ({store, km}) => `${displayName(store)} (${formatDistance(km)})`;
  const {status} = nearest;
  const normally = holidayName(new Date()) ? 'normally ' : '';
  const sentences = [];
  if (status.state === 'open') {
    sentences.push(`The nearest one, ${describe(nearest)}, is ${normally}open until ${status.until}.`);
  } else {
    const reason = status.state === 'unknown' ? 'has no published hours' :
      status.state === 'gone' ? 'is reported as permanently closed' :
      `is closed${status.opens ? ` and opens ${describeOpening(status, clock)}` : ''}`;
    sentences.push(`The nearest one, ${describe(nearest)}, ${reason}.`);
    sentences.push(nearestOpen ?
      `The nearest open one is ${describe(nearestOpen)}, ${normally}until ${nearestOpen.status.until}.` :
      'None of the others nearby is open now.');
  }
  // The sentence about the nearest one already covers that one.
  if (closed > (status.state === 'closed' ? 1 : 0) && nearestOpen) {
    sentences.push(`${closed} of the ${total} nearby ${closed === 1 ? 'is' : 'are'} closed now.`);
  }
  byId('nearby').textContent = sentences.join(' ');
}

/**
 * Warns on holidays, because the list only has regular hours. The dates are
 * calculated, so this appears and disappears by itself every year.
 */
function renderHoliday() {
  const holiday = holidayName(new Date());
  byId('holiday').hidden = !holiday;
  byId('holiday').textContent =
    `Today is ${holiday}. These are regular hours, so call the store before you visit.`;
}

/** Applies the filters and the order to the current search, and draws it. */
function render() {
  renderHoliday();
  byId('nearby').hidden = true;
  byId('partner-note').hidden = true;
  if (!current) {
    byId('results').replaceChildren();
    byId('more').hidden = true;
    byId('status').textContent = 'Type a postcode, a town, or a store name to start.';
    return;
  }
  const clock = dutchClock(new Date());
  const {point, label} = current;
  let {hint = ''} = current;
  const candidates = current.matches ?? stores;
  let ofKind = candidates.filter((store) => !filters.kind || store.kind === filters.kind);
  if (!ofKind.length && candidates.length) {
    // Someone who types the name of a partner wants to see that partner.
    ofKind = candidates;
    hint = filters.kind === 'shop' ? 'No official shop matches, so these are partner stores.' :
      'No partner matches, so these are official shops.';
  }
  const nearestFirst = ofKind.map((store) => ({store, status: openingStatus(store, clock),
        km: point ? distanceKm(point, store) : null}));
  const nearest = (a, b) => a.km - b.km;
  if (point) nearestFirst.sort(nearest);
  renderNearby(nearestFirst, clock);
  const rows = nearestFirst.filter((item) => !filters.openNow || item.status.state === 'open');
  if (point) {
    if (filters.sort === 'smart' && rows.length) {
      // "Open first" only makes sense among stores that a customer would visit.
      const nearby = rows.splice(0, selectNearby(rows).length).sort((a, b) =>
        STATE_ORDER[a.status.state] - STATE_ORDER[b.status.state] || nearest(a, b));
      rows.unshift(...nearby);
    }
  }
  const visible = rows.slice(0, shown);
  byId('partner-note').hidden = !visible.some(({store}) => store.kind === 'partner');
  byId('results').replaceChildren(...visible.map((item) => renderCard(item, clock)));
  byId('more').hidden = rows.length <= shown;
  const count = `${rows.length} ${rows.length === 1 ? 'store' : 'stores'}`;
  byId('status').textContent = !rows.length ?
    /media ?markt/i.test(label) ? 'MediaMarkt isn\'t in this list, because its stores are hard to reach.' :
      `No stores found for ${label}. Check the spelling, or turn off a filter.` :
    point ? `${count}, measured in a straight line from ${label}. ${hint}` :
      `${count} for ${label}. ${hint}`;
}

function show(result) {
  current = result;
  shown = PAGE_SIZE;
  render();
}

/**
 * Looks up the center of a full postcode. Only the postcode leaves the browser:
 * never a street, a house number, or a name.
 */
async function locatePostcode(zip) {
  if (postcodes.has(zip)) return postcodes.get(zip);
  const code = zip.replace(' ', '');
  const params = new URLSearchParams({q: code, rows: '1', fl: 'centroide_ll', fq: 'type:postcode'});
  params.append('fq', `postcode:${code}`);
  const response = await fetch(`${PDOK_URL}?${params}`,
      {signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit'});
  if (!response.ok) throw new Error(`PDOK answered ${response.status}`);
  const text = (await response.json()).response?.docs?.[0]?.centroide_ll ?? '';
  const match = /POINT\(([\d.]+) ([\d.]+)\)/.exec(text);
  const point = match && {lon: Number(match[1]), lat: Number(match[2])};
  postcodes.set(zip, point);
  return point;
}

async function searchPostcode({area, zip}, id) {
  const center = places.area(area);
  if (!center) {
    show({matches: [], label: `postcode ${zip || area}`});
    return;
  }
  const town = center.town && ` in ${center.town}`;
  // Show the area right away, and make the distances exact afterwards.
  show({point: postcodes.get(zip) ?? center, label: `postcode ${zip || area}${town}`});
  if (!zip || postcodes.has(zip)) return;
  await new Promise((resolve) => setTimeout(resolve, LOOKUP_PAUSE_MS));
  if (id !== searchId) return;
  try {
    const point = await locatePostcode(zip);
    if (id !== searchId || !point) return;
    current.point = point;
    render();
  } catch (error) {
    console.warn('Distances stay approximate:', error.message);
  }
}

function searchPlaceOrName(query) {
  const fromTown = (town, extra = {}) => show({point: town, label: town.town, ...extra});
  const town = places.town(query);
  if (town) {
    fromTown(town);
    return;
  }
  const {matches, city} = searchText(index, query);
  if (matches.length) {
    const start = city && places.town(city);
    if (start) fromTown(start);
    else show({matches: matches.map((match) => match.store), label: `"${query}"`});
    return;
  }
  const split = splitNameAndPlace(index, query);
  const near = split && places.town(split.place);
  if (near) {
    fromTown(near, {matches: split.stores});
    return;
  }
  const inside = places.townInside(query);
  if (inside) fromTown(inside, {hint: 'Add the postcode for exact distances.'});
  else show({matches: [], label: `"${query}"`});
}

/** Runs a search and keeps it in the address bar, so that it can be shared. */
function search() {
  const id = ++searchId;
  const query = byId('query').value.trim();
  byId('clear').hidden = !query;
  history.replaceState(null, '', query ? `#q=${encodeURIComponent(query)}` : location.pathname);
  if (!query) {
    current = null;
    render();
    return;
  }
  const postcode = findPostcode(query);
  if (postcode) searchPostcode(postcode, id);
  else searchPlaceOrName(query);
}

/** Lets one chip per group be active. */
function bindChipGroups() {
  for (const group of document.querySelectorAll('[data-filter]')) {
    group.addEventListener('click', ({target}) => {
      const chip = target.closest('.chip');
      if (!chip) return;
      for (const other of group.children) {
        other.setAttribute('aria-pressed', String(other === chip));
      }
      filters[group.dataset.filter] = chip.dataset.value;
      render();
    });
  }
  byId('open-now').addEventListener('click', () => {
    filters.openNow = !filters.openNow;
    byId('open-now').setAttribute('aria-pressed', String(filters.openNow));
    render();
  });
}

function bindEvents() {
  const input = byId('query');
  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, TYPING_PAUSE_MS);
  });
  byId('search').addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(timer);
    search();
    input.blur(); // Hides the keyboard on a phone.
  });
  byId('clear').addEventListener('click', () => {
    input.value = '';
    search();
    input.focus();
  });
  byId('more').addEventListener('click', () => {
    shown += PAGE_SIZE;
    render();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.target.matches('input')) return;
    event.preventDefault();
    input.select();
  });
  addEventListener('hashchange', searchFromHash);
  bindChipGroups();
  // Opening hours change with the time, but a hidden tab can wait.
  setInterval(() => document.hidden || render(), REFRESH_MS);
  document.addEventListener('visibilitychange', () => document.hidden || render());
}

function searchFromHash() {
  const query = new URLSearchParams(location.hash.slice(1)).get('q') ?? '';
  byId('query').value = query.slice(0, 120);
  search();
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.json();
}

async function main() {
  let updated;
  try {
    const [list, table] = await Promise.all(
        [getJson('data/stores.json'), getJson('data/places.json')]);
    ({stores, updated} = list);
    places = new Places(table);
  } catch (error) {
    byId('totals').textContent = '';
    byId('status').textContent = 'The store list did not load. Refresh the page to try again.';
    console.error(error);
    return;
  }
  index = buildIndex(stores);
  const shops = stores.filter((store) => store.kind === 'shop').length;
  byId('totals').textContent = `${shops} Odido shops and ${stores.length - shops} partner ` +
      `locations. List checked ${formatDate(updated)}.`;
  bindEvents();
  searchFromHash();
  byId('query').focus();
}

main();
