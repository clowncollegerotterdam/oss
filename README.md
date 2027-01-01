# Odido store finder

A static page that finds the nearest Odido shop or partner store. Search by postcode, address,
place, or store name at <https://clowncollegerotterdam.github.io/oss/>.

This is not an official Odido product.

## Search

| Query | Result |
| --- | --- |
| `1012 NX 25` | Stores nearest to that address |
| `1012` | Stores nearest to that postcode area |
| `Zwolle` | Stores nearest to the town center |
| `phonehouse ede` | The store with that name; one typo per word is fine |
| `ritel groningen` | Ritel stores, nearest to Groningen first |

Press <kbd>/</kbd> to jump to the search box. The address bar keeps your search, so you can share
the link.

## Data

`data/stores.json` contains only information that a public page shows:

- **Store list**: [odido.nl/winkels](https://www.odido.nl/winkels).
- **Addresses**: checked against the national address register through
  [PDOK](https://www.pdok.nl/). The card says so if the two disagree.
- **Hours, phone, and email**: the odido.nl shop page, the partner's own page, or a public listing.
  Each record has its source and the date of the last check.

Don't add dealer codes, internal mailboxes, staff names, or other data from internal tables. A test
fails if the best-known examples appear.

## Update the data

You need Node.js 20 or later. There are no packages to install.

```sh
node scripts/update-stores.mjs
node --test
```

The update takes a few minutes because odido.nl limits how fast you can read it. It stops
without changes if the list shrinks by more than 10 percent. Around public holidays it keeps the
regular hours when a page shows shorter ones.

Hours from a public listing aren't read again automatically. Check those by hand, then change
`hours` and `hoursFrom.checked` in `data/stores.json`.

## Run locally

```sh
python3 -m http.server
```

Then open <http://localhost:8000>. The page can't load its data from a `file://` address.
