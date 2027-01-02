# Odido Store Searcher

A static page that finds the nearest Odido shop or partner store. Search by postcode, address,
place, or store name at <https://clowncollegerotterdam.github.io/oss/>.

This isn't an official Odido product.

## Search

| Query | Result |
| --- | --- |
| `1012 NX` | Stores nearest to that postcode |
| `1012` | Stores nearest to that postcode area |
| `Zwolle`, or only `zwo` | Stores nearest to the town |
| `phonehouse ede` | The store with that name. One typo per word is OK |
| `ritel groningen` | Ritel stores, nearest to Groningen first |

The page shows official Odido shops first. Choose **Partners** or **Both** to see the rest. If you
type the name of a partner, that partner appears either way. Every partner has a warning to call
first, because partners can't do everything that an Odido shop can. The list
leaves out MediaMarkt, because its stores are hard to reach. `isExcluded` in `scripts/lib.mjs` keeps
the weekly update from adding it.

Results appear while you type. Press <kbd>/</kbd> to jump to the search box. The address bar keeps
your search, so you can share the link.

Searches stay in the browser. Only a full postcode goes to PDOK, the Dutch government map service,
to make distances exact. The page never sends a street or a house number.

## Data

`data/stores.json` contains only information that a public page shows:

- **Store list**: [odido.nl/winkels](https://www.odido.nl/winkels).
- **Addresses**: checked against the national address register through
  [PDOK](https://www.pdok.nl/). The card says so if the two disagree.
- **Hours, phone, and email**: the odido.nl shop page, the partner's own page, or a public listing.
  Odido publishes no phone numbers of its shops, so those come from openingstijden.nl, and only if
  the listing has the same postcode, or exactly the same street and number. The feed has no numbers
  of partners either. `scripts/phones.mjs` looks for them on the store pages of Phone House,
  Telecombinatie, Welcom, and Ritel, on the partner's own website, and on
  [OpenStreetMap](https://www.openstreetmap.org/copyright). A page only counts if it has the same
  postcode. The full search for missing numbers runs in the first week of each month. To run it
  now, use `--all-phones`.
  Each record has its source and the date of the last check.

Don't add dealer codes, internal mailboxes, staff names, or other data from internal tables. A test
fails if the best-known examples appear.

## Maintenance

The page needs no maintenance. Every Monday, `.github/workflows/update.yml` rebuilds the list, tests it, and
publishes it:

- It updates new and removed stores, addresses, and the hours on store pages.
- If a page doesn't answer, the earlier data stays. If the whole list looks wrong, the
  workflow publishes nothing, and GitHub sends an email about the failed run.
- Official shops have two sources for their hours: odido.nl, which counts, and openingstijden.nl.
  The card shows where they differ, and uses hours that the listing has for one date.
- Hours that came from a Google Maps listing can't be checked automatically, because Google doesn't
  allow copying them. The card links to Google Maps instead. After six months, the card warns
  about them, and after a year, the update removes them.
- The page calculates public holidays, so the notice comes and goes by itself every year.

To update the list now, run the workflow by hand, or use Node.js 22 or later:

```sh
node scripts/update-stores.mjs
node --test
```

This takes a few minutes, because odido.nl limits how fast you can read it.

## Run locally

```sh
python3 -m http.server
```

Then open <http://localhost:8000>. The page can't load its data from a `file://` address.

`data/places.json` comes from [occ](https://github.com/clowncollegerotterdam/occ), which refreshes it
every month.
