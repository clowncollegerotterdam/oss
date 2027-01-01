/**
 * Finds Dutch towns and postcode areas in a bundled table, so that what a
 * visitor types stays in the browser.
 */

/** Everyday names of towns with a formal name in the address register. */
const ALIASES = {
  'den haag': 's gravenhage', 'the hague': 's gravenhage', 'den bosch': 's hertogenbosch',
};
const MAX_SUGGESTIONS = 6;
/** House-number range that "1012 NX 25" can add after the postcode. */
const FULL_POSTCODE = /(?:^|[\s,])([1-9]\d{3})\s?([a-z]{2})(?=$|[\s,])/i;
const AREA_ONLY = /^([1-9]\d{3})(?: ?[a-z])?$/i;

/** Lowercases, and removes accents and punctuation. */
export function normalizeTown(text) {
  const name = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  return ALIASES[name] ?? name;
}

/** Finds a postcode in the text. A house number is left out on purpose. */
export function findPostcode(text) {
  const full = FULL_POSTCODE.exec(text);
  if (full) return {area: full[1], zip: `${full[1]} ${full[2].toUpperCase()}`};
  const area = AREA_ONLY.exec(text.trim());
  return area ? {area: area[1], zip: ''} : null;
}

export class Places {
  /** @param {!Object} data The contents of data/places.json. */
  constructor({provinces, towns, zips}) {
    this.zips = zips;
    const size = Map.groupBy(Object.values(zips), ([, , town]) => town);
    this.towns = towns.map(([town, province, lat, lon], index) => ({
      town, province: provinces[province], lat, lon, size: size.get(index)?.length ?? 0,
      key: town.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
          .replace(/[^a-z0-9]+/g, ' ').trim(),
    }));
    this.byKey = new Map();
    // Some names exist twice, such as Hengelo. The larger town goes first.
    for (const town of this.towns.toSorted((a, b) => b.size - a.size)) {
      if (!this.byKey.has(town.key)) this.byKey.set(town.key, town);
    }
  }

  /** Returns the center of a four-digit area, or null if it does not exist. */
  area(digits) {
    const entry = this.zips[digits];
    if (!entry) return null;
    const {town = '', province = ''} = this.towns[entry[2]] ?? {};
    return {town, province, lat: entry[0], lon: entry[1]};
  }

  /** Returns the town with exactly this name, or null. */
  town(text) {
    return this.byKey.get(normalizeTown(text)) ?? null;
  }

  /** Finds the town at the end or start of an address, or null. */
  townInside(text) {
    const words = normalizeTown(text).split(' ');
    for (let length = Math.min(5, words.length); length > 0; length--) {
      const town = this.town(words.slice(-length).join(' ')) ??
          this.town(words.slice(0, length).join(' '));
      if (town) return town;
    }
    return null;
  }

  /** Returns the town whose center is closest to a point. */
  nearest({lat, lon}) {
    // A degree of longitude is about 0.61 degrees of latitude in this country.
    const distance = (town) => (town.lat - lat) ** 2 + ((town.lon - lon) * 0.61) ** 2;
    return this.towns.reduce((best, town) => distance(town) < distance(best) ? town : best);
  }

  /** Lists the largest towns that start with the text. */
  suggest(text) {
    const start = normalizeTown(text);
    return start.length < 2 ? [] : this.towns.filter((town) => town.key.startsWith(start))
        .sort((a, b) => b.size - a.size).slice(0, MAX_SUGGESTIONS);
  }
}
