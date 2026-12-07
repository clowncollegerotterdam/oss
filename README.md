# Odido community monitor - GitHub Actions + Pages edition

A zero-dependency package that runs the Odido L1 community monitor as a **GitHub
Actions job every 5 minutes** and serves the dashboard via **GitHub Pages**.
The Actions runner fetches every source **directly server-side** (no CORS, no
public proxies), pre-builds all JSON, and commits it back - the page then just
reads its own `data/state.json`. "Could not fetch (all proxies cooling down)"
cannot happen on Pages because the page no longer talks to proxies at all.

The same `index.html` still works **standalone** (double-click, `file://`): it
detects there is no `data/` snapshot and falls back to the built-in proxy sync
engine, exactly like the single-file monitor you already use.

```
GitHub Actions (cron */5)                 GitHub Pages (static)
+-----------------------------------+     +---------------------------+
| scripts/fetch.mjs (Node 20, 0 deps)|     | index.html                |
|  - community feeds + unanswered    |     |  hydrates data/state.json |
|  - both outage megathreads         | --> |  ZERO proxy requests      |
|  - odido.nl storingen+software     |     |  auto-re-fetch every 5 min|
|  - allestoringen + downdetector    |     +---------------------------+
|  - KPN WBA/ODF/Reggefiber + ON-NL, |
|    Online.nl + Eneco, Essent,      |
|    Vattenfall, Greenchoice         |
|  - Freedom RSS fiber-layer feed    |
|  - community sitemap discovery     |
|  - Liander/Stedin/Enexis/Coteq/    |
|    RENDO/Westland (grid, zip level)|
|  - firmware seeds + official page  |
|  - Mijn Odido portal probe         |
|  - deep scan, PDOK geocoding,      |
|    PingScope, RIPEstat, SmokePing  |
|  commits data/*.json when changed  |
+-----------------------------------+
```

## Quick start

1. Create a **public** repository (public = Actions minutes are free; see the
   limits table below), e.g. `odido-monitor`.
2. Upload this package so the repo root contains `index.html`, `scripts/`,
   `data/` and `.github/` (drag-and-drop works; keep the folder structure,
   `.github` is hidden in some uploaders - verify it landed).
3. Settings -> Actions -> General -> **Workflow permissions** -> select
   **Read and write permissions** (the workflow commits the JSON).
4. Actions tab -> "Odido monitor data refresh" -> **Run workflow** (first data
   build; scheduled runs start automatically after this).
5. Settings -> Pages -> Build and deployment -> Source: **Deploy from a
   branch** -> Branch: `main`, folder `/ (root)` -> Save.
6. Open `https://<user>.github.io/<repo>/` - the status line shows
   "GitHub Actions data - updated X min ago - auto-sync every 5 min".

## Data files (all JSON, all tracked)

| File | Purpose |
| --- | --- |
| `data/state.json` | Full snapshot the dashboard hydrates: topics (with parsed replies, classifications, regions), outage trackers, wholesale/supplier trackers, power-grid events, firmware store, official changelog, megathread states, outage event log, PDOK geocode cache, PingScope probes, RIPEstat BGP, **Mijn Odido portal probe verdict (`moProbe`, v12.4)**, **heartbeat freshness (`lastChangeMs`, v12.5)** |
| `data/events.jsonl` | Append-only event log: megathread start/clear, community outage signals, **Mijn Odido portal start/clear**, tracker flips, power grid starts/clears, probe alerts, BGP drops - all with 30-day repeat counting |
| `data/history/snap-YYYYMMDD-HH.json` | Rolling hourly snapshots (last 72 kept) for trend/recurrence analysis - written only on change |
| `data/last-run.json` | Run metadata of the last run that CHANGED something: duration, per-lane ok/fail counts (including the `mijn-portal` probe lane), topics, new events |
| `data/geo.json` | Zipcode -> city/province resolutions (PDOK) used for region matching |
| `data/.sig.json` | Stable fingerprint of the last committed snapshot - the quiet-cycle skip marker (see "Efficiency" below) |

## Free-tier limits (keep in mind)

| Schedule | Repo | Runs/day | ~Runner time | Cost |
| --- | --- | --- | --- | --- |
| `*/5` | public | 288 | quiet ~35 s / busy ~90-190 s per run - $0 either way | $0 (unlimited for public standard runners) |
| `*/5` | private | 288 | worst case (every run busy) ~7 800 min | exceeds the 2 000 free minutes in ~4 days |
| `*/30` | private | 48 | worst case ~2 160 min | just over the free tier - use hourly |
| hourly | private | 24 | worst case ~1 080 min | fits the free tier |

Built-in cost guards: the fetcher self-caps at ~190 s per run
(`OCM_BUDGET_MS`), every fetch has its own timeout, the workflow caps at
6 minutes, and a **quiet cycle rewrites no data file at all** (stable
fingerprint, see below) so nothing is committed and **no Pages build runs** -
quiet nights cost ~35 s per run and zero builds. GitHub may delay scheduled
runs by a few minutes under load; `*/5` is best-effort, not a hard guarantee.
Scheduled workflows on repos with no activity for 60 days are disabled by
GitHub - the bot's own data commits keep the repo active.

### Efficiency: the stable-fingerprint skip (v12.4)

Before writing anything, the fetcher serializes ONLY the fields the dashboard
renders (topic ids/last-activity/replies/classifications/regions, outage log,
megathread states, tracker states, grid outage ids, PingScope loss-alert flags,
RIPE prefix counts, portal levels + probe verdict, geocode keys). Run ids,
timestamps, log tails and latency jitter are excluded. If the fingerprint is
byte-identical to the last committed snapshot (and younger than 12 h), state,
events, history and last-run files are left untouched - `git add data` stages
nothing, the commit step is a no-op, and the Pages deployment is skipped
entirely. Any real change (a reply, an outage start/clear, a tracker flip, a
grid event, a probe alert) always changes the fingerprint and commits as
before. The workflow log line tells you which path was taken:
`no meaningful change ... (no commit, no Pages build)` vs
`snapshot written: ...`.

Other efficiency choices: the workflow uses the **preinstalled Node on
ubuntu-latest** (no `actions/setup-node` - saves ~15 s per run, ~36 h per
month at `*/5`), checkout is the default shallow clone, and the commit step
uses `git diff --cached --quiet` so identical trees never push.

### Sync freshness model (v12.5/v12.6)

The dashboard status line distinguishes two clocks:

- **checked X min ago** - when the workflow last re-wrote the snapshot. A
  30-minute **heartbeat** guarantees this never exceeds ~30 min while the
  workflow is alive (the old model could leave a quiet snapshot untouched for
  up to 12 h, which looked exactly like "not syncing reliably"). Worst case
  ~2 heartbeat commits/hour - far under the Pages build rate limit.
- **last change Y min ago** - when data last ACTUALLY changed (a reply, an
  outage start/clear, a tracker flip). "checked 3 min ago - last change 41
  min ago" therefore means healthy-and-quiet, not broken.

Reliability hardening in the same release: every post-fetch step (deep scan,
portal aggregate, geocoding, snapshot write) is guarded, an emergency minimal
snapshot is written if the full write throws, transient recheck failures keep
the last known tracker/grid verdict for up to 6 h instead of flipping it to
"challenge", and the workflow prints a per-source sync summary in the job
summary so partial failures are visible at a glance.

v12.6 client-side hardening (answers "it doesn't sync reliably"):

- **Snapshot fallback chain** - the page tries `data/state.json` on Pages, then
  `raw.githubusercontent.com/<user>/<repo>/main/data/state.json`, then the
  jsDelivr mirror (`cdn.jsdelivr.net/gh/...`, last resort - its branch cache
  can lag up to ~12 h). Each candidate's result is logged in the boot log.
- **Auto-retry ladder** - a failed snapshot fetch is retried after 75 s, 150 s
  and 225 s instead of silently waiting for the next 5-min tick; any success
  resets the ladder.
- **SYNC DEGRADED status** - the Actions heartbeat keeps snapshot age under
  ~35 min while the workflow is alive. Past 45 min the status line itself says
  `SYNC DEGRADED - snapshot X min old, check the Actions tab` instead of
  claiming "auto-sync every 5 min" while stale.

## Data sources & public APIs (v12.6 inventory)

Everything below is fetched EVERY run; no per-cycle rotation. Verified live
December 2026. Endpoints marked API/JSON/RSS are machine-readable and can be
reused in other tooling without this project.

| Layer | Source | Endpoint | Type |
| --- | --- | --- | --- |
| Community | activity feeds + unanswered | `community.odido.nl/activity/recent?...`, `/activity/unanswered` | HTML (inSided) |
| Community | **sitemap discovery (v12.6)** | `community.odido.nl/sitemap-topics-1.xml` (~45k URLs + `<lastmod>`) | XML sitemap |
| Community | both outage megathreads | topics 284385 + 383670, `?sort=mostRecentFirst` | HTML |
| Odido official | storingen & onderhoud | `odido.nl/storingen-en-onderhoud` | HTML |
| Odido official | TV software updates | `odido.nl/service/tv/software-update` | HTML |
| Odido official | Mijn Odido portal probe | `mijn.odido.nl` (5xx/network = down, Akamai 403/429 = bot wall) | HTTP probe |
| Trackers | AlleStoringen / Downdetector NL | `allestoringen.nl/storing/odido/`, `downdetector.nl/storing/odido/` | HTML (bot-walled, proxied) |
| Fiber (FTTH) | KPN WBA/ODF layer | `allestoringen.nl/storing/kpn/` (alt: downdetector KPN) | HTML |
| Fiber (FTTH) | Reggefiber layer | `allestoringen.nl/storing/reggefiber/` (alt: downdetector) | HTML |
| Fiber (FTTH) | **ON-NL (ex-Reggefiber) (v12.6)** | `on-nl.com` | HTML (site is fragile/520-prone, best-effort) |
| Fiber (FTTH) | **Freedom RSS - official KPN/Reggefiber/ODF/WBA incidents (v12.6)** | `freedom.nl/storingen/rss/feed.xml` | **RSS** |
| Fiber (FTTH) | **Online.nl (KPN network) notices (v12.6)** | `online.nl/klantenservice/meldingen-en-storingen` | HTML (Cloudflare) |
| FWA | PingScope Odido FWA 5G probes (8 cities) | `smokeping.hostio.solutions/api/tree` + `/api/history`, header `x-pingscope: 1` | **JSON API** |
| Network | PingScope core + 8 FttH probes (XGS-PON ODF/WBA/GPON) | same JSON API | **JSON API** |
| Network | **comparison probes KPN / KPN FWA / VodafoneZiggo / Freedom (v12.6)** | same JSON API | **JSON API** |
| Network | **servperso SmokePing NL1/DE1 Odido + KPN + Ziggo targets (v12.6)** | `smokeping-nl1.servperso.net/.../smokeping.fcgi?target=NLISP.{ODIDONL,KPNNL,ZIGGONL}` | HTML + PNG graphs |
| Network | RIPEstat routing-status AS33915/AS28836 | `stat.ripe.net/data/routing-status/data.json` | **JSON API (CORS)** |
| Power grid | Liander (Alliander) | `liander.nl/api/outages/unresolved/locations` + `/api/outages/on-location/<CITY>` | **JSON API** |
| Power grid | Stedin Group (Stedin + Enduris + De Netwerk Groep; enduris.nl 301s to Stedin, Zeeland places verified in payload) | `web.stedin.net/api/sitecore/storingen/places?active=true` (+ per-place) | **JSON API** |
| Power grid | Enexis (incl. place detail pages) | `enexis.nl/storingen-en-onderhoud[/<place>]` | HTML (SSR tables) |
| Power grid | Coteq / Rendo (bot-protected, best-effort) | `coteqnetbeheer.nl/storingsoverzicht`, `rendonetwerken.nl/storingsoverzicht` | HTML |
| Power grid | **Westland Infra (v12.6)** | `westlandinfra.nl/storingen/` | HTML (informational page; state + zip evidence) |
| Power grid | national portal (link-out) | `gasenstroomstoringen.nl` (Netbeheer Nederland, 0800-9009) | web |
| Suppliers | Eneco / Essent / Vattenfall / Greenchoice report spikes | `allestoringen.nl/storing/<supplier>/` | HTML |
| Geo | PDOK locatieserver | `api.pdok.nl/bzk/locatieserver/search/v3_1/free` | **JSON API** |

Notes: kpn.com/service/storingen is a client-side per-address checker with no
scrapeable list (link-out); glaspoort.nl/mijn-status is per-address too. There
is no public inSided REST API and no RSS on community.odido.nl (404s verified)
- the sitemap is the machine-readable discovery channel.

## Mijn Odido portal health (v12.3, community-driven)

`mijn.odido.nl` and the Odido app have **no public status page** - so the monitor
uses the community AS the status source. Every topic (title + excerpt + board,
later re-checked over the full thread text) is tagged with portal flags:

- **MY ODIDO LOGIN** - login wording in a Mijn Odido context: "kan niet inloggen",
  "wachtwoord", "verificatiecode", "inlogcode", "account geblokkeerd", "2fa",
  "sms code", "buitengesloten", ... (amber badge, key icon).
- **MY ODIDO PORTAL DOWN** - outage wording: "storing", "down", "onbereikbaar",
  "onderhoud", "laadt niet", "wit scherm", "kapot", ... (red badge).
  Specificity rule: generic wording ("werkt niet", "fout 500") marks a portal
  outage ONLY when no login term matched - a "wachtwoord herstel werkt niet"
  topic is a login problem, not an outage.

The Action aggregates DISTINCT flagged topics over the last 24 h plus a 6 h
velocity window into levels: **0 quiet, 1 isolated (badge only - never alerts),
2 elevated, 3 likely outage**. Login thresholds are one topic stricter than
outage thresholds because single-user password trouble is routine while portal
outages are not. Crossing level 2 writes a `start` event (region "Mijn Odido")
to `data/events.jsonl` with a 30-day repeat count, and the dashboard (both on
Pages and standalone) shows it through the amber/red alert strip, the 7th KPI
tile ("Mijn Odido portal"), the "Mijn Odido" view chip and the outage-history
panel - the same notification path a line outage uses.

**v12.4 addition - the Actions run also probes the portal itself**
(`https://mijn.odido.nl/`). The verdict semantics are bot-wall aware, because
GitHub datacenter IPs routinely hit Akamai challenges:

| Probe verdict | Meaning | Effect on the portal-outage signal |
| --- | --- | --- |
| `up` | HTTP 2xx/3xx/normal 4xx | none (healthy) |
| `botwall` | 403/429/503 challenge | none - no signal either way, never a false alarm |
| `down` | HTTP 5xx after the retry | raises the community outage level to 2 -> start event |
| `unreachable` | network error | logged; community signal stays authoritative |

The verdict is stored in `data/state.json` as `moProbe`, shown in the
dashboard's connection log when the hosted snapshot hydrates, and participates
in the quiet-cycle fingerprint.

## Sorting & tagging (v12.2/v12.3 classification)

Classification is shared between the page and the fetcher (`scripts/lexicon.mjs`
is generated from the same rules that ship inside `index.html`), so the snapshot
and the live proxy mode always agree:

- Symptom taxonomy: outage signal / drops out / no internet / unstable / bad
  signal / slow / Wi-Fi / TV / voice / IPv6 / ports / login / **delivery (new)** /
  **Klik&Klaar (new)** / order-install / FWA / mobile / firmware / app / device swap /
  billing / compensation - multi-tag, first-match primary.
- **Klik&Klaar**: community topic **nr 5307 is pinned as the Klik&Klaar thread**
  and every topic in the `/klik-klaar-592` board (or with Klik(ck)&Klaar /
  self-install wording) gets the `klik` tag, so install-kit questions stop
  falling through as "Other".
- **Order threads -> modem swaps**: swap wording (`modem ruilen/swappen/
  vervangen`, "dead on arrival") outranks the plain order/delivery tags, so
  "order" threads that are really hardware swaps cluster as **Swap**, while pure
  order-status threads (track & trace, "bestelling geplaatst maar nog niet
  geleverd", eSIM orders) get the **Delivery** tag.
- The lexicon was tuned against a corpus scan of all recent community threads
  (the fetcher's `selftest` mode prints the per-run symptom distribution and
  the residual "Other" titles, so future gaps are easy to spot:
  `node scripts/fetch.mjs selftest page1.html page2.html`).
- **Mijn Odido portal/login tags** - see the section above; per-topic flags are
  computed by the same shared lexicon, so Pages data and standalone mode agree.
- **Fiber & FWA (v12.5)** - transport detection gained **Fiber (FTTH)** and
  **GPON/ONT** layers next to WBA/ODF/Reggefiber, the FWA bucket now
  recognizes Thuisinternet / T-Mobile Thuis / antenna wording, a dedicated
  **Fiber & FWA** view chip lists fiber-transport topics, the fiber-layer
  trackers (KPN WBA + **Reggefiber**, new) and the FttH/FWA probe matrix in
  one place, and the PingScope FttH/FWA probes keep feeding the Regions view.
- IR methodology behind the search: field-weighted BM25 (title x3, metadata x2,
  body x1) with NL/EN telecom synonym expansion and prefix matching; smart sort
  = fresh topics > strong outage signals > bumped old threads (marked, not
  disguised as new) > unanswered > staff replies, with exponential recency decay.

## Code quality: OWASP / CWE / Google style guide / dead-code policy

The project is kept free of unused or duplicated code and lint-clean with the
**Google JavaScript/HTML/CSS style guide** (`eslint-config-google`), with four
documented deviations for a single-file tool: `max-len` (long URL/regex/string
literals), `require-jsdoc`/`valid-jsdoc` (JSDoc is on new code, not retro-fitted
on 300 small functions) and `camelcase` (Dutch domain vocabulary). The shipped
`.eslintrc.json` encodes exactly that configuration - `npx eslint .` (needs a
one-time `npm i eslint@8 eslint-config-google`) reports **0 problems** for the
dashboard scripts, `scripts/fetch.mjs` and `scripts/lexicon.mjs`. A parse-level
no-unused-vars pass plus a declaration/CSS-class/sprite-id audit (the
`audit_deadcode.py` approach) drives the cleanup policy; the same audit found
and removed the last dead items (`POWER_MAX_AGE`, browser-only `loadJson`/
`saveJson` leftovers in the generated lexicon, eight unused M3 type-scale CSS
helpers). Security posture is documented in [SECURITY.md](SECURITY.md) -
OWASP Top 10 / ASVS and CWE mappings for the CSP, URL allowlist, output
escaping, prototype-pollution-safe JSON parsing, ReDoS-bounded regexes and
noopener links.

## Proxy policy (only as a fallback)

- On **Pages**: zero proxy requests - the page hydrates `data/state.json`
  committed by the workflow (same-origin, plus a `raw.githubusercontent.com`
  fallback with `Access-Control-Allow-Origin: *`, cache-busted per fetch).
- In the **Action**: direct server-side fetches first, with ONE quiet retry on
  transient bot walls (403/429/503) before giving up on a host. If direct
  still fails, a **10-route public-proxy pool** (mirror of the browser pool;
  allorigins raw+JSON, codetabs x2, cors.lol, cors.eu.org, cors.workers.dev,
  everyorigin, whateverorigin, jina reader) is tried in a **rotated order per
  URL**, so concurrent failing sources spread across proxies instead of
  stampeding the first one - the classic cause of "could not fetch" storms.
  Tracker sources additionally carry a second candidate URL (the `www.`
  variant) tried before a `challenge` state is recorded. Failures degrade
  gracefully and never block the run or the commit.
- **Standalone** (file://): the full proxy-race engine with per-proxy health,
  cooldowns and grace attempts (unchanged v12.1 behavior) - the proxies are
  kept as a fallback there on purpose, to be safe when no snapshot exists.

## Troubleshooting

### The three "deployed site" errors (most common)

**1. Console: `Failed to load resource: ... 404` + refresh button seems broken +
lots of "could not fetch" lines (power outage monitor included).**
All three symptoms have the same root cause: the page is being served over
http(s) but `data/state.json` is not reachable, so the dashboard silently ran
in proxy-fallback mode instead of GitHub-Actions mode. Check in this order:

1. Open `https://<user>.github.io/<repo>/data/state.json` in a browser.
   - **404?** The `data/` folder was not pushed or Pages serves the wrong
     branch/folder. The dashboard now shows an amber banner naming the exact
     URL it tried and why it failed; the connection log repeats the same fix.
   - Push the **full package**: `index.html`, `data/`, `scripts/`, `.github/`,
     `.nojekyll`. Watch out for hidden folders - `.github/` is invisible in
     Finder/Windows Explorer by default (macOS: Cmd+Shift+.; the zip keeps it,
     uploading loose files often drops it), and without it the 5-minute
     workflow never runs.
   - Settings -> Pages -> "Deploy from a branch" -> `main` -> `/ (root)`. If
     Pages points at `gh-pages` or `/docs`, the root files 404 exactly like
     this.
2. Is the workflow running? Actions tab -> "Odido monitor data refresh" ->
   the latest run must be green. First run: press **Run workflow** manually.
   If commits fail: Settings -> Actions -> General -> Workflow permissions ->
   **Read and write permissions**.
3. Repo must be **public** (private repos need paid Actions minutes AND paid
   Pages; on free accounts the site then serves 404s).
4. The favicon 404 (`favicon.ico`) is cosmetic only - the page ships a
   data-URI icon since v12.4.1, so this line should no longer appear.

**2. "Refresh now" hangs or seems dead.**
Fixed in v12.4.1: the refresh cycle is now wrapped in `try/finally`, so the
button can never stay stuck even if a store write throws, and a malformed
snapshot is logged (`snapshot hydrate failed (...)`) instead of silently
aborting the refresh. On Pages, "Refresh now" retries `data/state.json` first
and only falls back to the proxy engine when it truly cannot load it - with a
log line saying so. If the button is still slow, it is the proxy fallback
waiting out rate-limited public pools: fix the snapshot (case 1) and refreshes
take <1 s again.

**3. "could not fetch" on the power outage monitor / trackers on Pages.**
On Pages those numbers come from the snapshot (`data/state.json` -> `pwr`,
`ext`, `ext2` stores); the browser never fetches grid companies itself. Seeing
"could not fetch" there means the snapshot is missing (case 1) - once the
workflow commits data, the power panel is populated server-side (Liander,
Stedin, Enexis, Coteq, Rendo + supplier/fiber trackers) and cannot be blocked
by CORS.

- **Status reads "checked 3 min ago · last change 41 min ago"** -> that is the
  v12.5 freshness model working: the 30-minute heartbeat keeps the snapshot
  fresh while quiet cycles skip commits; "last change" is when data last
  actually changed. Stale beyond 30 min = the workflow is not running (case 1
  above).

### Older / general

- **Workflow log says "no meaningful change ... no commit"** -> that is the
  quiet-cycle fingerprint skip working as designed; nothing changed out there.
  A forced snapshot rewrite happens at least every 12 h.
- **Workflow did not commit** -> step 3 (workflow permissions) is missing.
- **Pages shows the README or 404** -> Pages must point at `main / (root)`;
  first deploy can take a minute.
- **Data stale (>30 min)** -> check the Actions tab; the last run summary is in
  `data/last-run.json`. Re-run the workflow manually; the page flags stale
  snapshots automatically and "Refresh now" falls back to the proxy engine.
- **Trackers show "bot-check on their side"** -> allestoringen/downdetector
  block datacenter IPs intermittently; the workflow now retries, tries the
  `www.` variant and rotates through the proxy pool first, but if it still
  challenges, community + official + power-grid lanes are the primary evidence
  and keep working.
- **"node >= 18 required" in the workflow** -> GitHub changed the preinstalled
  Node on ubuntu-latest; re-add the `actions/setup-node@v4` step shown as a
  comment in `.github/workflows/update.yml`.
