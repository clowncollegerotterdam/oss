#!/usr/bin/env node
/* ============================================================================
   Odido community monitor - GitHub Actions fetcher (v12.6)
   ----------------------------------------------------------------------------
   Server-side twin of the browser monitor. Runs in a scheduled GitHub Actions
   job (cron every 5 minutes) with ZERO npm dependencies (Node 20 built-in fetch):

     - fetches EVERY source EVERY run in parallel lanes (no per-cycle rotation):
       community feeds + unanswered, BOTH outage megathreads, official odido.nl
       software-update page, all external outage trackers (odido.nl storingen,
       allestoringen, downdetector), wholesale/supplier trackers (KPN WBA/ODF/
       Reggefiber + ON-NL + Online.nl + Eneco/Essent/Vattenfall/Greenchoice),
       ALL netbeheerders (Liander/Stedin(+Enduris+DNG)/Enexis/Coteq/RENDO/
       Westland Infra) incl. the place-detail pass, ALL firmware seeds, the
       community SITEMAP discovery feed (topics the activity feed misses),
       the Freedom Internet RSS fiber-layer feed (KPN/Reggefiber/ODF/WBA
       incidents with official begin/end times), deep scan of changed topics,
       PDOK geocoding, PingScope probe matrix (Odido + KPN/VodafoneZiggo/
       Freedom comparison groups), RIPEstat BGP, SmokePing vantage page checks
       (Odido + KPN/Ziggo comparison targets).
     - direct fetch first (one transient-retry for 403/429 bot walls): GitHub
       datacenter IPs do NOT need CORS proxies, so the Pages deployment never
       hits public-proxy rate limits ("blocked by proxies"). When direct STILL
       fails, a wide 10-route proxy pool (mirror of the browser pool) is tried
       in a per-URL rotated order - concurrent failures spread across proxies
       instead of stampeding one - each attempt time-bounded so Actions minutes
       stay capped.
     - v12.4 probing guarantees - EVERY source is hit EVERY run in one parallel
       sweep (no per-cycle rotation left except the bounded place-detail and
       deep-scan pools, which cover their whole backlog within the TTL):
         + new Mijn Odido portal probe (mijn.odido.nl): 5xx/network errors
           count, Akamai bot walls (403/429/503) do not; a portal DOWN verdict
           corroborates the community-driven portal-outage signal.
         + tracker/supplier sources carry a second candidate URL (www variant)
           tried before a challenge is recorded.
         + power-grid place-detail pass widened to 12 places/run (3 per JSON
           operator) at a 20 min TTL - first full coverage in ~10 runs, then
           steady-state refresh
         + stable-fingerprint skip: when nothing meaningful changed, no data
           file is touched -> nothing to commit -> no Pages build. Quiet
           5-minute cycles cost ~35 s of runner time, $0.
     - classification is IDENTICAL to the browser (shared lexicon.mjs, generated
       from the same source): outage/drops/down/unstable/signal/slow/wifi/tv/...
       + v12.2 Delivery/order-status + Klik&Klaar (topic 5307, board 592) +
       swap-wording outranks order tags ("order threads sort into modem swaps")
       + v12.3 Mijn Odido portal health: community-driven detection of portal
       outages and login problems (per-topic mo flags, 0-3 aggregate levels,
       start/clear events with 30-day repeat counting) - the portal has no
       official status page, so the community IS the status source.
     - diffs the new data against data/state.json and appends state changes
       (megathread start/clear, community outage signals, Mijn Odido portal
       start/clear, tracker flips, power grid starts/clears, probe alerts, BGP
       drops) to data/events.jsonl with 30-day repeat-occurrence counting.
     - writes data/state.json (the dashboard's snapshot), data/last-run.json and
       a rolling 72-hour history in data/history/. The workflow commits them
       only when content changed - quiet hours cost zero commits/builds.

   Free-tier budget: one run is capped by OCM_BUDGET_MS (default 190 s) and
   timeout-minutes: 6 in the workflow. 288 runs/day on a PUBLIC repo = free
   (Actions standard runners are unlimited for public repositories).
   ============================================================================ */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as L from './lexicon.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const HIST = path.join(DATA, 'history');
const VERSION = '12.6';

/* ---------------- config (mirrors the browser file) ---------------- */
const BASE = 'https://community.odido.nl';
const OFFICIAL_UPDATE_URL = 'https://www.odido.nl/service/tv/software-update';
const MEGA_URLS = [
  {id: '284385', name: 'Internet & TV outage megathread', url: BASE+'/algemeen-490/is-er-een-storing-bij-internet-tv-van-odido-284385'},
  {id: '383670', name: 'Mobile outage megathread', url: BASE+'/netwerk-en-verbinding-559/is-er-een-storing-met-de-mobiele-diensten-van-odido-383670'},
];
const FW_SEEDS = [
  {id: '377612', model: 'Mediabox', url: BASE+'/odido-tv-updates-en-meer-601/mediabox-377612'},
  {id: '377641', model: 'Odido Online TV app', url: BASE+'/odido-tv-updates-en-meer-601/odido-online-tv-app-en-webversie-377641'},
  {id: '380344', model: 'Android TV app', url: BASE+'/odido-tv-updates-en-meer-601/android-tv-380344'},
  {id: '380611', model: 'Router (auto-detect)', url: BASE+'/klik-klaar-592/firmware-update-380611'},
  {id: '358815', model: 'T-75', url: BASE+'/algemeen-538/zyxel-t-75-hoe-werkt-het-358815'},
  {id: '350643', model: 'T-56', url: BASE+'/algemeen-538/zyxel-t-56-hoe-werkt-het-350643'},
];
const EXT_SOURCES = [
  {id: 'odido-official', name: 'Odido.nl storingen & onderhoud', url: 'https://www.odido.nl/storingen-en-onderhoud'},
  {id: 'allestoringen', name: 'AlleStoringen (Downdetector data)', url: 'https://allestoringen.nl/storing/odido/', alt: 'https://www.allestoringen.nl/storing/odido/'},
  {id: 'downdetector', name: 'Downdetector NL', url: 'https://downdetector.nl/storing/odido/', alt: 'https://www.downdetector.nl/storing/odido/'},
];
const EXT2_SOURCES = [
  {id: 'kpn-wba', name: 'KPN network (WBA / ODF / Reggefiber layer)', url: 'https://allestoringen.nl/storing/kpn/', alt: 'https://www.downdetector.nl/storing/kpn/'},
  {id: 'kpn-fiber', name: 'KPN fiber layer (Reggefiber)', url: 'https://allestoringen.nl/storing/reggefiber/', alt: 'https://www.downdetector.nl/storing/reggefiber/'},
  {id: 'onnl', name: 'ON-NL (ex-Reggefiber) netwerk', url: 'https://www.on-nl.com/', alt: 'https://www.on-nl.com/netwerk'},
  {id: 'online-nl', name: 'Online.nl (KPN network) meldingen', url: 'https://www.online.nl/klantenservice/meldingen-en-storingen'},
  {id: 'eneco', name: 'Eneco (supplier)', url: 'https://allestoringen.nl/storing/eneco/', alt: 'https://www.allestoringen.nl/storing/eneco/'},
  {id: 'essent', name: 'Essent (supplier)', url: 'https://allestoringen.nl/storing/essent/', alt: 'https://www.allestoringen.nl/storing/essent/'},
  {id: 'vattenfall', name: 'Vattenfall (supplier)', url: 'https://allestoringen.nl/storing/vattenfall/', alt: 'https://www.allestoringen.nl/storing/vattenfall/'},
  {id: 'greenchoice', name: 'Greenchoice (supplier)', url: 'https://allestoringen.nl/storing/greenchoice/', alt: 'https://www.allestoringen.nl/storing/greenchoice/'},
];
/* v12.6 fiber-layer machine feed: Freedom Internet's outage RSS. Freedom rides
   on the same wholesale fiber layer as Odido (KPN WBA/ODF handover, Reggefiber
   / ON-NL), so official KPN/Reggefiber incidents surface here with begin/end
   times - usually BEFORE community topics spike. Parsed by L.parseFreedomRss. */
const FREEDOM_RSS_URL = 'https://freedom.nl/storingen/rss/feed.xml';
/* v12.6 discovery feed: the inSided community sitemap lists ALL topic URLs with
   a <lastmod> date. Topics that never surface in /activity/recent (instantly
   solved, low-traffic, moved boards) are still caught here. Actions-only lane:
   the file is ~6 MB, fine on a GitHub runner but too heavy for browser proxies. */
const SITEMAP_URL = 'https://community.odido.nl/sitemap-topics-1.xml';
const SITEMAP_MAX_AGE = 36*3600e3; // topics touched in the last 36 h are discovery candidates
const GRID_SOURCES = [
  {id: 'liander', short: 'Liander', name: 'Liander (Alliander)', mode: 'liander', json: true,
    api: 'https://www.liander.nl/api/outages/unresolved/locations',
    placeApi: (n)=>'https://www.liander.nl/api/outages/on-location/'+encodeURIComponent(String(n).toUpperCase()),
    cover: 'Noord-Holland · Flevoland · Friesland · Utrecht · noord Gelderland'},
  {id: 'stedin', short: 'Stedin', name: 'Stedin · Enduris · De Netwerk Groep', mode: 'stedin', json: true,
    api: 'https://web.stedin.net/api/sitecore/storingen/places?active=true',
    placeApi: (n)=>'https://web.stedin.net/api/sitecore/storingen/places?place='+encodeURIComponent(n)+'&active=true',
    cover: 'Zuid-Holland · Zeeland (Enduris merged 2023; enduris.nl 301s to Stedin) · Utrecht · west Noord-Brabant'},
  {id: 'enexis', short: 'Enexis', name: 'Enexis Netbeheer', mode: 'enexis', json: false,
    api: 'https://www.enexis.nl/storingen-en-onderhoud',
    placeApi: (n)=>'https://www.enexis.nl/storingen-en-onderhoud/'+encodeURIComponent(String(n).toLowerCase()),
    cover: 'Limburg · Noord-Brabant · Groningen · Drenthe · Overijssel'},
  {id: 'coteq', short: 'Coteq', name: 'Coteq Netbeheer', mode: 'generic', json: false,
    api: 'https://coteqnetbeheer.nl/storingsoverzicht', alt: 'https://www.coteqnetbeheer.nl/storingsoverzicht', cover: '~60 municipalities Ov/GE/DR'},
  {id: 'rendo', short: 'RENDO', name: 'RENDO Netwerken', mode: 'generic', json: false,
    api: 'https://www.rendonetwerken.nl/storingsoverzicht', alt: 'https://rendonetwerken.nl/storingsoverzicht', cover: 'Noord-Veluwe'},
  {id: 'westland', short: 'Westland Infra', name: 'Westland Infra Netbeheer', mode: 'generic', json: false,
    api: 'https://westlandinfra.nl/storingen/', alt: 'https://westlandinfra.nl/storing-en-onderhoud',
    cover: 'Gemeente Westland (Naaldwijk, \'s-Gravenzande, De Lier, Monster, Poeldijk) - regional netbeheerder (ex-Delta service area)'},
];
const GRID_OP_CONC = 3; const GRID_DETAIL_CONC = 4; const GRID_DETAIL_MAX = 12; const GRID_PLACE_TTL = 20*60e3;
const SMOKE_HOSTS = [
  {id: 'nl1', name: 'Looking glass NL1 (servperso)', page: 'https://smokeping-nl1.servperso.net/smokeping/smokeping.fcgi?target=NLISP.ODIDONL', tgt: 'ODIDONL'},
  {id: 'de1', name: 'Looking glass DE1 (servperso)', page: 'https://smokeping-de1.servperso.net/smokeping/smokeping.fcgi?target=NLISP.ODIDONL', tgt: 'ODIDONL'},
  // v12.6 comparison targets on the same looking glass: when Odido AND KPN (or
  // Ziggo) both degrade from NL1, the fault sits upstream/shared; only-Odido
  // degradation points at Odido itself. Same page-check mechanics, own target.
  {id: 'kpnnl', name: 'Looking glass NL1 - KPN layer (comparison)', page: 'https://smokeping-nl1.servperso.net/smokeping/smokeping.fcgi?target=NLISP.KPNNL', tgt: 'KPNNL', cmp: true},
  {id: 'ziggonl', name: 'Looking glass NL1 - Ziggo (comparison)', page: 'https://smokeping-nl1.servperso.net/smokeping/smokeping.fcgi?target=NLISP.ZIGGONL', tgt: 'ZIGGONL', cmp: true},
];
const PS_API = 'https://smokeping.hostio.solutions/api/';
const PS_HDR = {'x-pingscope': '1'};
const ODIDO_ASNS = [
  {id: 'a33915', asn: '33915', label: 'AS33915 · Odido (T-Mobile Netherlands, TNF-AS)'},
  {id: 'a28836', asn: '28836', label: 'AS28836 · Odido service infrastructure'},
];

const PAGES = Math.max(1, Math.min(3, +(process.env.OCM_PAGES||1)));
const DEEPSCAN = Math.max(0, Math.min(20, +(process.env.OCM_DEEPSCAN||12)));
const GEO_BUDGET = 12;
const BUDGET_MS = +(process.env.OCM_BUDGET_MS||190000);
const started = Date.now();
const timeLeft = ()=> BUDGET_MS-(Date.now()-started);

/* ---------------- tiny HTTP layer: direct first, proxy fallback second ---------------- */
const UA = 'OdidoCommunityMonitor/'+VERSION+' (GitHub Actions; L1 support tool; contact: repo owner)';
/* mirror of the browser PROXIES pool minus the two browser-only opt-in routes
   (heroku-anywhere needs a per-session /corsdemo cookie, reef-get is a sleeping
   free Render dyno) - server-side these all work without any opt-in */
const PROXY_FALLBACKS = [
  {id: 'allorigins', build: (u)=>'https://api.allorigins.win/raw?url='+encodeURIComponent(u)}, // 20 req/min per IP
  {id: 'codetabs', build: (u)=>'https://api.codetabs.com/v1/proxy?quest='+encodeURIComponent(u)}, // 5 req/s, 625 KB cap
  {id: 'cors.lol', build: (u)=>'https://api.cors.lol/?url='+encodeURIComponent(u)},
  {id: 'cors.eu.org', build: (u)=>'https://cors.eu.org/'+u},
  {id: 'cors.workers.dev', build: (u)=>'https://test.cors.workers.dev/?'+u},
  {id: 'allorigins-json', build: (u)=>'https://api.allorigins.win/get?url='+encodeURIComponent(u), json: true},
  {id: 'codetabs-alt', build: (u)=>'https://api.codetabs.com/v1/proxy/?quest='+encodeURIComponent(u)},
  {id: 'everyorigin', build: (u)=>'https://everyorigin.jwvbremen.nl/get?url='+encodeURIComponent(u), json: true},
  {id: 'whateverorigin', build: (u)=>'https://whateverorigin.org/get?url='+encodeURIComponent(u), json: true},
  {id: 'jina-html', build: (u)=>'https://r.jina.ai/'+u, textOnly: true}, // cleaned text - raw lanes only
];
function looksValid(txt, opts) {
  if (!txt || typeof txt!=='string') return false;
  if (opts && opts.validate) return !!opts.validate(txt);
  if (opts && opts.raw) return txt.length > 400;
  return txt.length > 1000 && /odido|storing|onderhoud|community/i.test(txt.slice(0, 20000));
}
async function timedFetch(url, ms, headers) {
  const ac = new AbortController();
  const t = setTimeout(()=>ac.abort(new Error('timeout')), ms);
  try {
    return await fetch(url, {signal: ac.signal, redirect: 'follow',
      headers: Object.assign({'user-agent': UA, 'accept-language': 'nl-NL,nl;q=0.9,en;q=0.6'}, headers||{})});
  } finally {
    clearTimeout(t);
  }
}
const SRC = {}; // per-source fetch bookkeeping for last-run.json (ok/fail per lane)
function srcTick(lane, ok, detail) {
  const s = SRC[lane] = SRC[lane]||{ok: 0, fail: 0};
  ok ? s.ok++ : s.fail++;
  s.lastErr = ok ? '' : String(detail||'').slice(0, 160);
}
const sleep = (ms)=>new Promise((r)=>setTimeout(r, ms));
/* deterministic per-URL rotation: concurrent failures start at different pool
   offsets instead of stampeding the first proxy (shared-IP hammering = 429 for
   every lane at once - the root cause of "could not fetch" storms) */
function proxyOrder(url) {
  let h = 7;
  for (const ch of String(url)) h = ((h*31)+ch.charCodeAt(0))>>>0;
  const off = h%PROXY_FALLBACKS.length;
  return PROXY_FALLBACKS.slice(off).concat(PROXY_FALLBACKS.slice(0, off));
}
async function fetchText(url, opts) {
  opts = opts||{};
  // 1) direct - GitHub runners need no CORS proxy for any of these hosts.
  //    One quiet retry for transient bot walls (403/429/503) and network errors
  //    before falling back to proxies; other statuses (404, ...) skip the retry.
  for (let attempt=0; attempt<2 && timeLeft()>8000; attempt++) {
    try {
      const r = await timedFetch(url, opts.timeout||15000, opts.headers);
      if (r.ok) {
        const txt = await r.text();
        if (looksValid(txt, opts)) {
          srcTick(opts.lane||'direct', true);
          return {txt, via: 'direct'};
        }
        srcTick(opts.lane||'direct', false, 'content rejected ('+txt.length+' bytes)');
        if (attempt===0 && timeLeft()>12000) await sleep(1200);
        continue;
      }
      srcTick(opts.lane||'direct', false, 'HTTP '+r.status);
      if (attempt===0 && (r.status===403||r.status===429||r.status===503) && timeLeft()>12000) {
        await sleep(1200);
        continue;
      }
      break;
    } catch (e) {
      srcTick(opts.lane||'direct', false, e.message);
      if (attempt===0 && timeLeft()>12000) {
        await sleep(1200);
        continue;
      }
      break;
    }
  }
  // 2) proxy fallbacks (bot-protected trackers) - rotated per URL, each bounded,
  //    never blocks the run
  for (const p of proxyOrder(url)) {
    if (timeLeft() < 14000) break;
    try {
      const r = await timedFetch(p.build(url), opts.pTimeout||12000, p.headers||opts.headers);
      if (!r.ok) continue;
      let txt = await r.text();
      if (p.json) {
        try {
          const j = JSON.parse(txt);
          txt = j.contents||j.content||j.data||'';
        } catch (e) {
          continue;
        }
      }
      if (p.textOnly && opts.validate) continue; // jina returns cleaned text, not HTML
      if (looksValid(txt, opts)) {
        srcTick(opts.lane||'direct', true);
        return {txt, via: p.id};
      }
    } catch (e) {/* next proxy */}
  }
  throw new Error('could not fetch '+url+' (direct+retry + '+PROXY_FALLBACKS.length+' rotated fallbacks)');
}
async function runPool(tasks, maxConc) {
  const out = new Array(tasks.length); let i = 0;
  const workers = Array.from({length: Math.min(maxConc, tasks.length)}, async ()=>{
    while (i < tasks.length) {
      const idx = i++; try {
        out[idx] = await tasks[idx]();
      } catch (e) {
        out[idx] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/* ---------------- inSided markup parsers (regex ports of the DOM versions) ---------------- */
function decode(s) {
  return String(s||'').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;|&#8217;/gi, '\'')
      .replace(/&#38;/gi, '&').replace(/&#(\d+);/g, (m, d)=>String.fromCodePoint(+d)).trim();
}
function stripTags(s) {
  return decode(String(s||'').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function staffOfMemberHref(href) {
  const m = String(href||'').match(/\/members\/([a-z0-9\-]+)-(\d+)/i);
  return m ? L.isStaffWord(m[1]) : false;
}
function staffLabelIn(seg) {
  const m = seg.match(/class="profilelabel[^"]*">\s*<img[^>]+(?:title="([^"]*)"|alt="([^"]*)")/) ||
         seg.match(/class="qa-usertitle[^"]*"[^>]*title="([^"]*)"/) ||
         seg.match(/class="qa-usertitle[^"]*"[^>]*>([^<]{1,60})</);
  const v = m ? (m[1]||m[2]||'') : '';
  return {label: decode(v), staff: L.isStaffWord(v)};
}
function numAfter(seg, marker) {
  const i = seg.indexOf(marker);
  if (i<0) return 0;
  const m = seg.slice(i, i+2400).match(/thread-meta-item__text[^>]*>\s*([\d.\s]*\d)/);
  return m ? parseInt(m[1].replace(/[^\d]/g, ''), 10)||0 : 0;
}
const ANNOUNCE_RE = /\b(aankondiging|herinnering|winactie|levertijden|inflatiecorrectie|kalender|actietopic)\b/i;
const SPECIAL_TOPICS = {'5307': {tag: 'klik', note: 'Klik&Klaar'}};
const KLIKK_BOARD_RE = /klik-klaar-592/i;
function applySpecialTags(item, id) {
  const sp = SPECIAL_TOPICS[String(id||item.id||'')];
  if (sp && sp.tag && !(item.tags||[]).includes(sp.tag)) item.tags = [sp.tag, ...(item.tags||[])];
  if ((sp && sp.tag==='klik') || KLIKK_BOARD_RE.test((item.board||'')+' '+(item.url||'')+' '+(item.excerpt||''))) {
    item.sym = 'klik';
    if (!(item.tags||[]).includes('klik')) item.tags = ['klik', ...(item.tags||[])];
  }
  return item;
}
function parseFeedHtml(html, opts) {
  opts = opts||{};
  if (html.length > 900000) html = html.slice(0, 900000);
  const out = [];
  const re = /class="[^"]*qa-topic-block[^"]*js-thread[^"]*"/g;
  const marks = []; let m;
  while ((m = re.exec(html))) marks.push(m.index);
  for (let i=0; i<marks.length; i++) {
    const block = html.slice(Math.max(0, marks[i]-160), i+1<marks.length ? marks[i+1] : Math.min(html.length, marks[i]+14000));
    const idm = block.match(/js-thread-id-(\d+)/);
    if (!idm) continue;
    const id = idm[1];
    const titleM = block.match(/class="thread-list-block__title-link"[^>]*>([\s\S]{1,240}?)<\/span>/);
    const linkM = block.match(/<a[^>]+href="(https:\/\/community\.odido\.nl\/[^"]+)"[^>]+class="[^"]*qa-topic-title[^"]*"/) ||
               block.match(/<a[^>]+class="[^"]*qa-topic-title[^"]*"[^>]*href="(https:\/\/community\.odido\.nl\/[^"]+)"/);
    const exM = block.match(/class="thread-list-block__content[^"]*"[^>]*>([\s\S]{0,900}?)<\/p>/);
    const boardM = block.match(/class="topic-view_header-item_category-link"[^>]*>([\s\S]{1,80}?)</);
    let boardUrl = '';
    const bUm = block.match(/<a[^>]+href="(https:\/\/community\.odido\.nl\/[a-z0-9\-]+-\d+)"/);
    if (bUm && !/\/members\//.test(bUm[1])) boardUrl = bUm[1];
    const authM = block.match(/<a[^>]+class="qa-username[^"]*"[^>]*href="(https:\/\/community\.odido\.nl\/members\/[^"]+)"[^>]*>([\s\S]{1,80}?)<\/a>/) ||
               block.match(/<a[^>]+href="(https:\/\/community\.odido\.nl\/members\/[^"]+)"[^>]+class="qa-username[^"]*"[^>]*>([\s\S]{1,80}?)<\/a>/);
    const authStaff = authM ? staffOfMemberHref(authM[1]) : false;
    const lbl = staffLabelIn(block);
    const lu = block.indexOf('thread-meta-item--last-update');
    const luSeg = lu>=0 ? block.slice(lu, lu+3000) : block;
    const luStaff = staffLabelIn(luSeg).staff;
    const luTime = luSeg.match(/<time[^>]*\sdatetime="([^"]+)"/i); // /i: inSided emits dateTime (camelCase)
    const replies = (()=>{
      const am = block.match(/aria-label="(\d+)\s+reacties/); if (am) return +am[1];
      return numAfter(block, 'thread-meta-item--comments');
    })();
    const views = numAfter(block, 'qa-topic-meta-views');
    const solved = block.includes('icon--thread-solved');
    const isQ = block.includes('icon--question-circle');
    const title = titleM ? stripTags(titleM[1]) : '(untitled)';
    const excerpt = exM ? L.clamp(stripTags(exM[1]), 320) : '';
    const hay = title+' '+excerpt;
    const item = {
      id, title,
      url: L.safeUrl((linkM ? linkM[1] : (boardUrl||BASE)).split('#')[0]),
      board: boardM ? decode(boardM[1]).trim() : '',
      author: authM ? decode(authM[2]) : '',
      authorStaff: authStaff || lbl.staff || L.isStaffWord(authM?authM[2]:''),
      lastReplierStaff: luStaff,
      excerpt, replies, views, solved, question: isQ,
      unanswered: !!opts.unanswered || replies===0,
      lastAct: (luTime && !isNaN(Date.parse(luTime[1]))) ? Date.parse(luTime[1]) : 0, // 0 = unknown: merge keeps the previous value instead of churning
      mega: false,
      announce: ANNOUNCE_RE.test(hay),
    };
    item.outage = L.classifyOutage({title, excerpt, board: item.board, mega: false});
    item.sym = L.classifySymptom(hay);
    item.mo = L.moFlags(hay); // v12.3 Mijn Odido portal/login detection
    item.tags = [...new Set([item.sym, ...L.symptomTags(hay)])].filter((k)=>k!=='misc');
    item.devices = L.detectDevices(hay);
    item.vers = L.extractVersions(hay).slice(0, 3);
    item.devKind = L.classifyDeviceKind(hay+' '+item.board+' '+item.url);
    item.transport = L.detectTransport(hay);
    item.zips = L.extractZips(hay);
    item.cities = L.extractCities(hay);
    if (!item.cities.length) {
      const prov = L.extractProvinces(hay);
      if (prov.length) item.cities = [{name: prov[0].name, prov: prov[0].prov, via: 'list'}];
    }
    item.region = item.cities.length ? item.cities[0] : null;
    applySpecialTags(item, id);
    out.push(item);
  }
  return out;
}
function parseTopicHtml(html, url) {
  const newestFirst = /sort=mostRecentFirst/.test(String(url||''));
  const res = {url, title: '', solution: null, fulltext: '', nPosts: 0, posts: [], lastPostAt: null, newestFirst};
  if (html.length > 900000) html = html.slice(0, 900000);
  const tM = html.match(/<h1[^>]+class="[^"]*qa-thread-title[^"]*"[^>]*>([\s\S]{1,300}?)<\/h1>/) ||
          html.match(/class="qa-thread-title[^"]*"[^>]*>([\s\S]{1,300}?)<\/h1>/);
  res.title = tM ? stripTags(tM[1]) : '';
  // accepted answer (bestanswer reply box)
  const bIdx = html.search(/post--bestanswer/);
  if (bIdx >= 0) {
    const seg = html.slice(Math.max(0, bIdx-600), bIdx+16000);
    const aM = seg.match(/class="qa-username[^"]*"[^>]*>([\s\S]{1,80}?)<\/a>/);
    const lbl = staffLabelIn(seg);
    const timeM = seg.match(/list-item--publish-date[\s\S]{0,800}?<time[^>]*>([\s\S]{1,80}?)<\/time>/);
    const cM = seg.match(/class="post__content[^"]*"[^>]*>([\s\S]{0,9000}?)<\/div>\s*<div/);
    const pM = seg.match(/id="post(\d+)"/);
    res.solution = {
      author: aM ? decode(aM[1]) : '',
      rank: lbl.label,
      staff: lbl.staff,
      text: L.clamp(stripTags(cM ? cM[1] : ''), 700),
      when: timeM ? decode(timeM[1]) : '',
      postUrl: pM ? url+'?postid='+pM[1]+'#post'+pM[1] : url,
    };
  }
  // post boxes in document order: id="topicNNN" (opening post) / id="postNNN" (reply);
  // per-post time from <time datetime> if present, else the tooltip text nodes that
  // follow the post box (inSided renders "nov 27, 2026 1:43 p.m. UTC" there).
  const re = /id="((?:topic|post)\d+)"|class="tooltip__content[^"]*publish-date[^"]*"[^>]*>([^<]{1,60})</g;
  const marks = []; let m;
  while ((m = re.exec(html))) marks.push({i: m.index, post: m[1]||null, tip: m[2]||null});
  let cur = null;
  const markTime = (c, ms)=>{
    if (c && !c.when && ms && !isNaN(ms)) {
      c.when = ms; res.lastPostAt = Math.max(res.lastPostAt||0, ms);
    }
  };
  for (let k=0; k<marks.length; k++) {
    const mk = marks[k];
    const end = k+1<marks.length ? marks[k+1].i : Math.min(html.length, mk.i+20000);
    if (!mk.post) {
      markTime(cur, L.postDateMs(mk.tip));
      continue;
    }
    const seg = html.slice(mk.i, end);
    const aM = seg.match(/class="qa-username[^"]*"[^>]*>([\s\S]{1,80}?)<\/a>/) ||
            seg.match(/<a[^>]+href="(https:\/\/community\.odido\.nl\/members\/[^"]+)"[^>]+class="qa-username[^"]*"[^>]*>([\s\S]{1,80}?)<\/a>/);
    const author = aM ? decode(aM[2]||aM[1]) : '';
    const lbl = staffLabelIn(seg);
    const dt = seg.match(/<time[^>]*\sdatetime="([^"]+)"/i); // /i: inSided emits dateTime (camelCase)
    const cM = seg.match(/class="post__content[^"]*"[^>]*>([\s\S]{0,9000}?)<\/div>\s*<div/);
    const cTxt = cM ? L.clamp(stripTags(cM[1]), 420) : '';
    cur = {
      opener: mk.post.startsWith('topic'),
      author,
      staff: staffOfMemberHref((seg.match(/href="(https:\/\/community\.odido\.nl\/members\/[^"]+)"/)||[])[1]) || lbl.staff,
      rank: lbl.label,
      when: dt ? Date.parse(dt[1]) : null,
      text: cTxt,
    };
    if (cur.author) {
      markTime(cur, dt ? Date.parse(dt[1]) : null);
      res.posts.push(cur);
    }
  }
  if (res.posts.length) {
    res.nPosts = res.posts.length;
    res.fulltext = L.clamp(res.posts.map((p)=>p.text).join(' · '), 12000);
  } else {
    const bare = html.match(/class="post__content[^"]*"[^>]*>([\s\S]{0,9000}?)<\/div>/g) || [];
    res.nPosts = bare.length;
    res.fulltext = L.clamp(bare.map((x)=>stripTags(x)).join(' · '), 12000);
  }
  if (!res.fulltext) res.fulltext = L.clamp(L.htmlToText(html), 6000);
  return res;
}
/* store the latest replies of a thread (port of the browser storeReplies) */
function storeReplies(t, res) {
  let reps = (res.posts||[]).filter((p)=>!p.opener && p.text);
  if (!reps.length) return;
  reps = res.newestFirst ? reps.slice(0, 12).reverse() : reps.slice(-12);
  const fresh = reps.map((p)=>({a: p.author, s: p.staff?1:0, r: L.clamp(p.rank||'', 40), t: p.when, x: p.text}));
  const key = (r)=>(r.a||'')+'|'+(r.t||0)+'|'+r.x.slice(0, 60);
  const old = (t.repliesData||[]).filter((r)=>!fresh.some((f)=>key(f)===key(r)));
  const merged = old.concat(fresh);
  if (merged.every((r)=>r.t)) merged.sort((x, y)=>x.t-y.t);
  t.repliesData = merged.slice(-10);
  if (res.lastPostAt) t.lastReplyAt = Math.max(t.lastReplyAt||0, res.lastPostAt);
}
/* full-text re-classification + region extraction (pure parts of deepEnrich) */
function deepEnrich(t, res, geoQ) {
  t.deepAt = Date.now();
  t.scanReplies = t.replies;
  const full = res.fulltext||'';
  if (!full) return;
  const hay = (t.title+' '+t.excerpt+' '+full).slice(0, 14000);
  const deepSym = L.classifySymptom(hay);
  const deepOut = L.classifyOutage({title: t.title, excerpt: full.slice(0, 1500), board: t.board, mega: t.mega});
  if (t.sym==='misc' && deepSym!=='misc' && !t.mega) t.sym = deepSym;
  if (deepOut && deepOut.yes && !(t.outage&&t.outage.yes)) t.outage = deepOut;
  const tg = L.symptomTags(hay);
  if (tg.length) t.tags = [...new Set([...(t.tags||[]), ...tg])];
  if (!t.tags || !t.tags.length) t.tags = t.sym!=='misc' ? [t.sym] : [];
  const z = L.extractZips(full); const c = L.extractCities(full); const p = L.extractProvinces(full); const st = L.extractStreets(full);
  t.zips = [...new Set([...(t.zips||[]), ...z])].slice(0, 10);
  if (!t.cities) t.cities = [];
  const names = new Set((t.cities||[]).map((x)=>x.name));
  for (const x of c) {
    if (!names.has(x.name)) {
      t.cities.push(x); names.add(x.name);
    }
  }
  for (const x of p) {
    if (!names.has(x.name)) {
      t.cities.push(x); names.add(x.name);
    }
  }
  t.streets = [...new Set(st.map((s)=>s.label))].slice(0, 6);
  (t.zips||[]).forEach((z2)=>geoQ.push({kind: 'zip', val: z2}));
  (t.cities||[]).slice(0, 2).forEach((cc)=>geoQ.push({kind: 'city', val: cc.name}));
  const dv = L.detectDevices(hay);
  if (dv.length) t.devices = [...new Set([...(t.devices||[]), ...dv])];
  const tr = L.detectTransport(hay);
  if (tr.length) t.transport = tr;
  if (!t.vers||!t.vers.length) {
    const vs = L.extractVersions(hay); if (vs.length) t.vers = vs.slice(0, 3);
  }
  const dk = L.classifyDeviceKind(hay+' '+(t.board||'')+' '+(t.url||''));
  if (dk) t.devKind = dk;
  const deepMo = L.moFlags(hay); // v12.3: full thread text can flip the Mijn Odido flag
  if (deepMo) {
    t.mo = {hit: true,
      outage: !!((t.mo&&t.mo.outage)||deepMo.outage),
      login: !!((t.mo&&t.mo.login)||deepMo.login)};
  }
  applySpecialTags(t, t.id);
}

/* ---------------- stores + diff engine (state carried in data/state.json) ---------------- */
const state = {olog: [], mega: {}, fw: {}, ext: {}, ext2: {}, off: {entries: [], when: 0},
  pwr: {}, psSeen: {}, ripePrev: {}, ps: null, smoke: {}, topics: {}, cycle: 0, lastGoodAt: 0};
function loadPrev() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8'));
    if (!j || !j.version) return;
    if (Date.now()-(j.generatedMs||0) > 7*86400e3) return; // stale snapshot: start fresh, no false diffs
    state.olog = Array.isArray(j.olog) ? j.olog.slice(0, 240) : [];
    state.mega = j.mega||{};
    state.fw = j.fw||{};
    state.ext = j.ext||{};
    state.ext2 = j.ext2||{};
    state.off = j.off||{entries: [], when: 0};
    state.pwr = j.pwr||{};
    state.mo = j.mo||{login: 0, outage: 0}; // v12.3 portal-health level state
    state.moProbe = j.moProbe||null; // v12.4 portal probe verdict (persists for the fingerprint)
    state.psSeen = (j.ps && j.ps.seen)||{};
    state.ps = j.ps||null;
    state.smoke = j.smoke||{};
    state.ripePrev = j.ripe||{}; // NET.ripe keeps "<id>_prev" keys for the drop check
    state.cycle = j.stateCycle||0;
    state.lastGoodAt = j.lastGoodAt||0;
    for (const t of (j.topics||[])) state.topics[t.id] = t;
    log('restored previous snapshot: '+Object.keys(state.topics).length+' topics, '+state.olog.length+' logged events, cycle '+state.cycle);
  } catch (e) {/* first run */}
}
/* outage event log (same record shape + dedupe key as the browser) */
const newEvents = [];
function ologPush(ev) {
  ev.at = ev.at || Date.now();
  ev.k = ev.src+'|'+ev.kind+'|'+(ev.region||'')+'|'+String(ev.txt||'').slice(0, 80);
  const dup = state.olog.find((e)=>e.k===ev.k && ev.at-(e.at||0) < 15*60e3);
  if (dup) return false;
  state.olog.unshift(ev);
  if (state.olog.length > 240) state.olog.length = 240;
  newEvents.push(ev);
  return true;
}
function repeatCount(kind, src, region) {
  const now = Date.now();
  return state.olog.filter((e)=>e.kind===kind && e.src===src && (e.region||'')===region &&
    now-(e.at||0) < 30*86400e3).length;
}
/* v12.3 Mijn Odido portal health: level transitions become start/clear events
   (region "Mijn Odido") exactly like line-outage events - same log, same 30-day
   repeat counting, same dashboard notification path. */
function moApply(sig) {
  state.mo = state.mo || {login: 0, outage: 0};
  for (const kind of ['login', 'outage']) {
    const prev = state.mo[kind]||0;
    const cur = sig[kind].level;
    if (prev===cur) continue;
    if (cur>=2 && prev<2) {
      const rep = repeatCount('start', 'community', 'Mijn Odido');
      ologPush({src: 'community', kind: 'start', region: 'Mijn Odido',
        txt: 'portal '+kind+' signal: '+sig[kind].n+' topic(s) in 24h' +
          (rep>=1 ? ' (repeat #'+(rep+1)+' in 30d)' : '')});
    } else if (prev>=2 && cur<2) {
      ologPush({src: 'community', kind: 'clear', region: 'Mijn Odido',
        txt: 'portal '+kind+' signal back to '+(cur===1 ? 'isolated' : 'quiet')});
    }
    state.mo[kind] = cur;
  }
}
/* topic merge: the browser ingest() diff semantics, computed server-side once */
function mergeTopic(t) {
  const old = state.topics[t.id];
  const now = Date.now();
  if (!old) {
    t.firstSeen = now; t.prevAct = null; t.updated = false; t.isOld = false;
    if (!t.lastAct) t.lastAct = now; // unknown last activity: treat as fresh
    if (t.outage && t.outage.strong) {
      const reg = (t.region&&t.region.name)||'';
      const rep = repeatCount('start', 'community', reg);
      ologPush({src: 'community', kind: 'start', id: t.id, region: reg,
        txt: t.title + (rep>=1 ? ' (repeat #'+(rep+1)+' in 30d)' : '')});
    }
    state.topics[t.id] = t;
    return;
  }
  const actChanged = t.lastAct && old.lastAct && Math.abs(t.lastAct-old.lastAct)>60000;
  const repliesUp = t.replies > (old.replies||0);
  const age = now-(old.firstSeen||now);
  if (!t.lastAct && old.lastAct) t.lastAct = old.lastAct; // time attr unparsable this run: keep the known value (no false churn)
  t.firstSeen = old.firstSeen;
  t.prevAct = old.lastAct;
  t.updated = (actChanged||repliesUp) && (now-(old.firstSeen||0) < 36*3600e3);
  t.isOld = age > 36*3600e3;
  t.bumped = t.isOld && (actChanged||repliesUp);
  t.updatedAt = t.updated||t.bumped ? now : (old.updatedAt||null);
  t.updatedDelta = repliesUp ? t.replies-old.replies : (old.updatedDelta||0);
  t.solution = old.solution || null;
  t.repliesData = old.repliesData || undefined;
  t.lastReplyAt = old.lastReplyAt;
  t.deepAt = old.deepAt;
  t.scanReplies = old.scanReplies;
  state.topics[t.id] = t;
}
/* megathread status machine (port of megaStatusApply/ingestMega) */
function megaIngest(mega, res) {
  const old = state.topics[mega.id];
  const now = Date.now();
  const sig = (res.fulltext||'').slice(0, 300);
  const lastPost = res.lastPostAt||0;
  const t = {id: mega.id, title: res.title||mega.name, url: mega.url, board: mega.name,
    author: '', authorStaff: true, lastReplierStaff: true,
    excerpt: L.clamp(res.fulltext, 320), replies: old?old.replies:res.nPosts, views: old?old.views:0,
    solved: false, question: false, unanswered: false, sym: 'misc',
    lastAct: old ? Math.max(old.lastAct||0, lastPost) : (lastPost||now), mega: true};
  if (old) {
    const changed = old.megaSig !== sig;
    t.firstSeen = old.firstSeen;
    t.prevAct = old.lastAct;
    t.megaSig = sig;
    t.updated = changed && (now-(old.firstSeen||0) < 36*3600e3);
    t.isOld = (now-(old.firstSeen||0)) > 36*3600e3;
    t.bumped = t.isOld && changed;
    t.updatedAt = changed ? now : (old.updatedAt||null);
    t.updatedDelta = changed ? (old.updatedDelta||0)+1 : (old.updatedDelta||0);
  } else {
    t.firstSeen = now; t.megaSig = sig; t.updated=false; t.isOld=false;
  }
  // dated status line -> state machine
  const st = L.parseMegaStatus(res);
  const prev = state.mega[mega.id];
  if (st) {
    const changed = !prev || prev.st!==st.st || prev.dateTxt!==st.dateTxt;
    t.megaState = {st: st.st, dateTxt: st.dateTxt, txt: st.txt,
      changedAt: changed ? Date.now() : ((prev&&prev.changedAt)||0),
      repeat: (prev&&prev.repeat)||0};
    if (changed) {
      let kind = 'update';
      if (st.st==='active' && (!prev || prev.st==='clear' || prev.st==='unknown')) kind = 'start';
      else if (st.st==='clear' && prev && prev.st==='active') kind = 'clear';
      if (kind==='start' && prev && prev.st==='clear') t.megaState.repeat = ((prev&&prev.repeat)||0)+1;
      t.megaState.lastKind = kind;
      state.mega[mega.id] = {st: st.st, dateTxt: st.dateTxt, txt: st.txt,
        changedAt: t.megaState.changedAt, repeat: t.megaState.repeat, lastKind: kind};
      const region = mega.id==='383670' ? 'Mobiel' : 'Internet + TV';
      if (kind!=='update') ologPush({src: 'mega', id: mega.id, kind, region, txt: '['+st.dateTxt+'] '+st.txt});
      else ologPush({src: 'mega', id: mega.id, kind, region, txt: '['+st.dateTxt+'] status line updated (outage unchanged): '+st.txt});
      log('megathread '+mega.id+' state: '+(prev?prev.st+' -> '+st.st:st.st)+' ['+st.dateTxt+'] event='+kind);
    }
  } else if (!t.megaState) {
    t.megaState = {st: 'unknown', dateTxt: '', txt: '', changedAt: (prev&&prev.changedAt)||0, lastKind: (prev&&prev.lastKind)||''};
  }
  if (res.posts && res.posts.length) storeReplies(t, res);
  if (res.solution && !t.solution) t.solution = res.solution;
  const cur = t;
  if (cur.megaState && cur.megaState.st!=='unknown') {
    cur.outage = {yes: cur.megaState.st==='active', strong: cur.megaState.st==='active',
      why: 'megathread status ['+cur.megaState.dateTxt+']'};
  }
  state.topics[mega.id] = t;
}
/* power-grid diff (port of gridDiff, store lives in state.pwr). The diff is
   SCOPED PER PLACE: each place-detail fetch only replaces its own slice, so the
   rotating detail pass can never log false start/clear pairs for places it did
   not just fetch (run-to-run churn). st.outages stays the merged active set for
   topic matching. */
function gridDiff(op, list, scope) {
  const st = state.pwr[op.id] = state.pwr[op.id] || {};
  st.placeOutages = st.placeOutages||{};
  const prev = st.placeOutages[scope]||{};
  const next = {};
  for (const o of list) next[o.id] = o;
  let s=0; let c=0;
  for (const id of Object.keys(next)) {
    if (prev[id]) continue;
    const o = next[id];
    const rep = repeatCount('start', 'power', o.place);
    ologPush({src: 'power', kind: 'start', id: op.id+'|'+id, region: o.place,
      txt: op.short+': '+(o.kind==='maintenance'?'maintenance':'power outage')+' '+o.place +
        (o.zips.length ? ' ('+o.zips.slice(0, 3).join(', ')+(o.zips.length>3?' …':'')+')' : '') +
        (o.status ? ' - '+o.status : '') + (rep>=1 ? ' (repeat #'+(rep+1)+' in 30d)' : '')});
    s++;
  }
  for (const id of Object.keys(prev)) {
    if (next[id]) continue;
    const o = prev[id];
    ologPush({src: 'power', kind: 'clear', id: op.id+'|'+id+'c', region: o.place,
      txt: op.short+': '+(o.kind==='maintenance'?'maintenance ended':'power restored')+' '+o.place +
        (o.zips.length ? ' ('+o.zips.slice(0, 3).join(', ')+(o.zips.length>3?' …':'')+')' : '')});
    c++;
  }
  st.placeOutages[scope] = next;
  const merged = {}; // union of all place scopes = active set used by topic matching
  for (const k of Object.keys(st.placeOutages)) {
    for (const id of Object.keys(st.placeOutages[k])) merged[id] = st.placeOutages[k][id];
  }
  st.outages = merged;
  const ks = Object.keys(st.placeOutages);
  if (ks.length > 200) for (const k of ks.slice(0, ks.length-200)) delete st.placeOutages[k];
  return {started: s, cleared: c};
}
function extDiff(store, src, r, prevState) {
  if (prevState && r.state && r.state!==prevState && r.state!=='challenge' && prevState!=='challenge') {
    ologPush({src: 'tracker', kind: r.state==='issues' ? 'start' : 'clear', region: src.name,
      txt: src.name+': '+prevState+' -> '+r.state+(r.note?' ('+r.note+')':'')});
  }
}
/* firmware stores (browser processFwSeed/processOfficialUpdates minus localStorage) */
function fwAddVersion(model, v, srcUrl, srcTitle, whenMs) {
  const now = Date.now();
  const f = state.fw[model] || {known: []};
  if (!f.latest) {
    f.latest = v; f.when = whenMs||now; f.srcUrl = srcUrl; f.srcTitle = srcTitle||'';
    f.known = [...new Set([...(f.known||[]), v])].slice(-40);
    state.fw[model] = f; return 0;
  }
  if (!f.known.includes(v) && L.verCmp(v, f.latest) > 0) {
    f.prev = f.latest; f.prevWhen = f.when;
    f.latest = v; f.when = whenMs||now; f.updateAt = now; f.srcUrl = srcUrl; f.srcTitle = srcTitle||'';
    f.known = [...new Set([...(f.known||[]), v])].slice(-40);
    state.fw[model] = f;
    log('FW UPDATE '+model+': '+(f.prev||'?')+' -> '+v+' ('+srcTitle+')');
    return 1;
  }
  f.when = f.when||now; state.fw[model] = f;
  return 0;
}

/* ---------------- geocoding (PDOK direct - no proxy needed server-side) ---------------- */
async function pdok(q, type) {
  const u = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free?rows=1' +
          (type ? '&fq=type:'+type : '') + '&q=' + encodeURIComponent(q);
  const r = await timedFetch(u, 9000, {});
  if (!r.ok) throw new Error('HTTP '+r.status);
  const j = await r.json();
  return j && j.response && j.response.docs && j.response.docs[0] || null;
}
function geoKey(kind, val) {
  return kind+'|'+String(val).toUpperCase();
}
async function geocodeAll(queue) {
  const geo = {};
  try {
    Object.assign(geo, JSON.parse(fs.readFileSync(path.join(DATA, 'geo.json'), 'utf8')));
  } catch (e) {}
  const seen = new Set(Object.keys(geo));
  let n = 0;
  for (const q of queue) {
    if (n >= GEO_BUDGET || timeLeft() < 15000) break;
    const k = geoKey(q.kind, q.val);
    if (seen.has(k)) continue;
    try {
      let doc = null;
      if (q.kind==='zip') doc = await pdok(String(q.val).replace(/\s+/g, ' '), 'postcode');
      else if (q.kind==='city') doc = await pdok(q.val, 'gemeente');
      else if (q.kind==='street') doc = await pdok(q.val+' nederland', 'adres');
      if (doc) {
        const name = doc.woonplaatsnaam || doc.gemeentenaam || doc.weergavenaam || q.val;
        const prov = doc.provincienaam || '';
        if (name && prov) geo[k] = {name: L.titleCaseNL(name), prov, kind: q.kind, val: String(q.val)};
      }
      n++;
    } catch (e) {/* skip - unresolved evidence simply never groups */}
  }
  if (n) fs.mkdirSync(DATA, {recursive: true}), fs.writeFileSync(path.join(DATA, 'geo.json'), JSON.stringify(geo));
  return geo;
}

/* ---------------- lanes ---------------- */
const logBuf = [];
function log(s) {
  const ts = new Date().toISOString().slice(11, 19);
  logBuf.push('['+ts+'] '+s);
  if (logBuf.length > 40) logBuf.shift();
}
function cycleUrls() {
  const urls = [BASE+'/activity/recent?sort=lastActivityAt&page=1', BASE+'/activity/unanswered'];
  if (PAGES>=2) urls.push(BASE+'/activity/recent?sort=lastActivityAt&page=2');
  if (PAGES>=3) urls.push(BASE+'/activity/recent?sort=lastActivityAt&page=3');
  return urls;
}
async function laneFeeds() {
  const geoQ = [];
  const urls = cycleUrls();
  const results = await runPool(urls.map((u)=>async ()=>{
    const r = await fetchText(u, {lane: 'feeds', validate: (s)=>/qa-topic-block/.test(s)});
    const arr = parseFeedHtml(r.txt, {unanswered: /unanswered/.test(u)});
    for (const t of arr) {
      (t.zips||[]).forEach((z)=>geoQ.push({kind: 'zip', val: z}));
      (t.streets||[]).slice(0, 2).forEach((s)=>geoQ.push({kind: 'street', val: s}));
      mergeTopic(t);
    }
    return arr.length;
  }), 3);
  const n = results.reduce((a, b)=>a+(b||0), 0);
  log('feeds: '+n+' topics from '+urls.length+' page(s)');
  return {n, geoQ};
}
async function laneMegathreads() {
  await runPool(MEGA_URLS.map((mega)=>async ()=>{
    const u = mega.url+(mega.url.includes('?')?'&':'?')+'sort=mostRecentFirst';
    const r = await fetchText(u, {lane: 'megathreads', validate: (s)=>/qa-topic-post-box|post__content/.test(s)});
    const res = parseTopicHtml(r.txt, u);
    megaIngest(mega, res);
    log('megathread '+mega.id+': '+res.nPosts+' latest posts scanned for regions/symptoms');
  }), 2);
}
async function laneOfficialUpdates() {
  const r = await fetchText(OFFICIAL_UPDATE_URL, {lane: 'official-updates', raw: true});
  const entries = L.parseOfficialUpdates(r.txt);
  let ev = 0;
  for (const e of entries) {
    for (const v of (e.vers||[])) {
      const model = L.modelForVersion(e, v);
      if (model) ev += fwAddVersion(model, v, OFFICIAL_UPDATE_URL, 'odido.nl official', e.date);
    }
  }
  state.off = {entries: entries.slice(0, 20), when: Date.now()};
  log('official software-update page: '+entries.length+' entr(ies)'+(ev?', '+ev+' new version event(s)':''));
}
async function laneTrackers(store, sources, laneName) {
  await runPool(sources.map((src)=>async ()=>{
    const prevState = state[store][src.id] && state[store][src.id].state;
    // primary + www-variant candidate: some bot walls only sit on one host form
    const urls = [src.url, src.alt].filter(Boolean);
    let lastErr = null;
    for (const u of urls) {
      try {
        const r = await fetchText(u, {lane: laneName, raw: true});
        const parsed = L.parseExternal(r.txt);
        parsed.when = Date.now(); parsed.url = u;
        state[store][src.id] = parsed;
        extDiff(store, src, parsed, prevState);
        log(laneName+' '+src.id+': '+parsed.state+' - '+parsed.note+(u!==src.url?' [alt url]':''));
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) {
      // v12.5 recent-state preservation: a transient recheck failure (bot wall,
      // rate limit, source outage) keeps the last known clear/issues verdict for
      // up to 6 h instead of flipping a healthy source to 'challenge' - the
      // dashboard then shows the last known state plus a recheck-failed hint
      // instead of a false "could not fetch".
      const prevRec = state[store][src.id];
      const freshPrev = prevRec && (prevRec.state==='clear'||prevRec.state==='issues'||prevRec.state==='possible') &&
        prevRec.when && (Date.now()-prevRec.when < 6*3600e3);
      if (freshPrev) {
        state[store][src.id] = Object.assign({}, prevRec, {err: String(lastErr.message||'').slice(0, 160)});
        log(laneName+' '+src.id+' recheck failed ('+lastErr.message+') - keeping last known '+prevRec.state);
      } else {
        state[store][src.id] = {state: 'challenge', note: 'could not fetch ('+lastErr.message+')', when: Date.now(), url: src.url};
        log(laneName+' '+src.id+' fail: '+lastErr.message);
      }
    }
  }), 3);
}
async function laneGrid() {
  // 1) overview: ALL operators every run
  await runPool(GRID_SOURCES.map((op)=>async ()=>{
    const st = state.pwr[op.id] = state.pwr[op.id] || {};
    try {
      if (op.mode==='generic') {
        // v12.5 alt URL (www variant) tried before giving up on the operator
        let r = null; let lastE = null;
        for (const u of [op.api, op.alt].filter(Boolean)) {
          try {
            r = await fetchText(u, {lane: 'power-grid', raw: true}); break;
          } catch (e2) { lastE = e2; }
        }
        if (!r) throw lastE||new Error('no reachable url');
        const parsed = L.parseGridGeneric(r.txt);
        st.state = parsed.state; st.note = parsed.note; st.zips = parsed.zips; st.cities = parsed.cities;
      } else {
        const r = await fetchText(op.api, {lane: 'power-grid',
          validate: (s)=>{
            try {
              JSON.parse(s);
            } catch (e) {
              return /storing|onderhoud|places|locations|outage/i.test(s.slice(0, 20000));
            } return /storing|onderhoud|places|locations|outage/i.test(s.slice(0, 20000));
          }});
        const places = op.mode==='liander' ? L.lianderPlaces(r.txt) : op.mode==='stedin' ? L.stedinPlaces(r.txt) : L.enexisPlaces(r.txt);
        st.places = places; st.placeIdx = st.placeIdx||0;
        st.state = places.length ? 'issues' : 'clear';
        st.note = places.length ? places.length+' place(s) with active events - detail pass runs in parallel' : 'no active events';
      }
      st.when = Date.now(); st.lastOk = Date.now(); st.err = ''; st.url = op.api;
      log('power '+op.id+': '+st.state+' - '+st.note);
    } catch (e) {
      // v12.5 recent-state preservation (same rule as the tracker lane): a fresh
      // last known verdict (<=6 h) survives a transient recheck failure.
      const freshPrev = (st.state==='clear'||st.state==='issues') && st.lastOk &&
        (Date.now()-st.lastOk < 6*3600e3);
      st.state = freshPrev ? st.state : (st.state==='issues' ? 'issues' : 'challenge');
      st.err = e.message;
      st.note = freshPrev ? String(st.note||'')+' (recheck failed - showing last known state)' : 'could not fetch ('+e.message+')';
      st.when = Date.now(); st.url = op.api;
      log('power '+op.id+' skip ('+e.message+')'+(freshPrev?' - kept last known '+st.state:''));
    }
  }), GRID_OP_CONC);
  // 2) detail pass: stalest places across ALL JSON/SSR operators
  const now = Date.now();
  const targets = [];
  for (const op of GRID_SOURCES) {
    if (op.mode==='generic') continue;
    const st = state.pwr[op.id];
    if (!st || !st.places || !st.places.length || !st.when) continue;
    st.placeDone = st.placeDone||{};
    let mine = 0;
    for (let k=0; k<st.places.length && mine<3 && targets.length<GRID_DETAIL_MAX; k++) {
      const idx = ((st.placeIdx||0)+k) % st.places.length;
      const p = st.places[idx];
      const key = op.id+'|'+(p.slug||p.name);
      if (now-(st.placeDone[key]||0) > GRID_PLACE_TTL) {
        targets.push({op, place: p, key, st, idx}); mine++;
      }
    }
  }
  await runPool(targets.map((t)=>async ()=>{
    const tp = t.place;
    try {
      const r = await fetchText(t.op.placeApi(tp.slug||tp.name), {lane: 'power-grid',
        validate: (s)=>{
          if (t.op.json) {
            try {
              JSON.parse(s);
            } catch (e) {
              return false;
            }
          } return s.length>100;
        }});
      let list = [];
      if (t.op.mode==='liander') list = L.lianderOutages(t.op, r.txt, tp.name);
      else if (t.op.mode==='stedin') list = L.stedinOutages(t.op, r.txt, tp.name);
      else list = L.enexisOutages(t.op, r.txt, tp.name);
      const d = gridDiff(t.op, list, tp.slug||tp.name);
      t.st.placeDone[t.key] = Date.now();
      t.st.placeIdx = ((t.idx||0)+1) % t.st.places.length;
      t.st.detailAt = Date.now();
      if (d.started||d.cleared) log('power '+t.op.id+' ['+tp.name+']: '+d.started+' started / '+d.cleared+' cleared -> outage log');
    } catch (e) {
      log('power detail '+t.op.id+' ['+tp.name+'] skip ('+e.message+')');
    }
  }), GRID_DETAIL_CONC);
  L.takeGeoCollected().forEach((z)=>GEO_QUEUE.push({kind: 'zip', val: z}));
  for (const op of GRID_SOURCES) { // geocode active events' zips for region matching
    const st = state.pwr[op.id];
    if (st && st.outages) Object.values(st.outages).forEach((o)=>(o.zips||[]).slice(0, 4).forEach((z)=>GEO_QUEUE.push({kind: 'zip', val: z})));
  }
}
const GEO_QUEUE = [];
async function laneFirmware() {
  await runPool(FW_SEEDS.map((seed)=>async ()=>{
    try {
      const r = await fetchText(seed.url, {lane: 'firmware', raw: true});
      const txt = L.htmlToText(r.txt).replace(/\s+/g, ' ');
      const kind = L.classifyDeviceKind(txt+' '+seed.url);
      if (kind !== 'update') {
        log('fw seed '+seed.id+' skipped (not an update announcement: '+(kind||'no device context')+')'); return;
      }
      const models = seed.model==='Router (auto-detect)' ?
        L.detectDevices(txt).filter((mm)=>/^T-\d+/.test(mm)||mm==='Mediabox') :
        [seed.model];
      const vers = L.extractVersions(txt);
      if (!vers.length || !models.length) return;
      let ev = 0;
      for (const model of models) {
        let top = vers[0];
        for (const v of vers) if (L.verCmp(v, top) > 0) top = v;
        ev += fwAddVersion(model, top, seed.url, 'community seed '+seed.id, Date.now());
      }
      if (ev) log('firmware lane: '+ev+' update(s) detected');
    } catch (e) {
      log('fw skip '+seed.id+' ('+e.message+')');
    }
  }), 3);
}
async function laneRipe() {
  const now = Date.now();
  const prevAll = state.ripePrev||{};
  const ripe = {}; // carry over previous records (minus "_prev" keys, re-added below)
  for (const k of Object.keys(prevAll)) if (!/_prev$/.test(k) && k!=='when') ripe[k] = prevAll[k];
  await Promise.all(ODIDO_ASNS.map(async (a)=>{
    try {
      const u = 'https://stat.ripe.net/data/routing-status/data.json?resource=AS'+a.asn;
      const r = await timedFetch(u, 10000, {});
      if (!r.ok) throw new Error('HTTP '+r.status);
      const j = await r.json();
      const d = (j && j.data) || {};
      const rec = {
        p4: (d.announced_space && d.announced_space.v4 && d.announced_space.v4.prefixes)||0,
        p6: (d.announced_space && d.announced_space.v6 && d.announced_space.v6.prefixes)||0,
        v4: (d.visibility && d.visibility.v4 && d.visibility.v4.ris_peers_seeing)||0,
        vT: (d.visibility && d.visibility.v4 && d.visibility.v4.total_ris_peers)||0,
        when: now};
      ripe[a.id] = rec;
      log('ripestat AS'+a.asn+': '+rec.p4+' v4 / '+rec.p6+' v6 prefixes, visible '+rec.v4+'/'+rec.vT+' peers (direct)');
      const prev = prevAll[a.id+'_prev'];
      if (prev && prev.p4>0 && rec.p4>0 && rec.p4 < prev.p4*0.5) {
        ologPush({src: 'ripe', kind: 'update', region: 'AS'+a.asn,
          txt: 'announced prefixes dropped '+prev.p4+' -> '+rec.p4+' - possible routing event'});
      }
      ripe[a.id+'_prev'] = {p4: rec.p4, p6: rec.p6};
    } catch (e) {
      log('ripestat AS'+a.asn+' fail: '+e.message);
    }
  }));
  ripe.when = now;
  state.ripe = ripe;
}
/* PingScope city in the dashboard's shape {n, prov} (extractCities returns
   {name, prov} - the dashboard reads city.n everywhere, so convert at the
   source to keep hotspots/regions matching working for probe evidence). */
function psCityShape(c) {
  return c ? {n: c.name, prov: c.prov||''} : null;
}
async function lanePingScope() {
  try {
    // one retry: the PingScope dyno can be waking up (free Render instance)
    let r = null;
    for (let a=0; a<2 && !r; a++) {
      try {
        r = await fetchText(PS_API+'tree', {lane: 'pingscope', headers: PS_HDR, timeout: 20000, raw: true,
          validate: (s)=>{
            try {
              const j=JSON.parse(s); return !!(j && Array.isArray(j.targets) && Array.isArray(j.groups));
            } catch (e) {
              return false;
            }
          }});
      } catch (e) {
        if (a===1 || timeLeft()<15000) throw e;
        log('pingscope tree retry after: '+e.message);
        await sleep(2500);
      }
    }
    const tree = JSON.parse(r.txt);
    const gname = {};
    (tree.groups||[]).forEach((g)=>{
      gname[g.id]=g.name;
    });
    const targets = [];
    for (const t of (tree.targets||[])) {
      const g = String(gname[t.group_id]||'').trim();
      const n = String(t.name||'');
      // v12.6: Odido targets (core/ftth/fwa) PLUS the comparison groups on the
      // same instance (KPN, KPN FWA, VodafoneZiggo, Freedom) - the cmp bucket
      // answers "is it only Odido or is the whole NL ecosystem affected?".
      const isOd = /^odido/i.test(n) || /odido/i.test(g);
      const isCmp = /^(kpn|kpn fwa|vodafoneziggo|freedom)$/i.test(g);
      if (!isOd && !isCmp) continue;
      const bucket = !isOd ? 'cmp' : (/fwa/i.test(g) ? 'fwa' : (/^odido$/i.test(g) ? 'ftth' : 'core'));
      const s = (t.series||[])[0]||{};
      const last = s.last||{};
      targets.push({id: t.id, name: t.name, bucket, grp: isCmp ? g : '',
        ms: last.median!=null ? Math.round(last.median*100)/100 : null,
        loss: last.loss!=null ? Math.round(last.loss*10)/10 : null,
        loss1h: s.loss_1h!=null ? Math.round(s.loss_1h*10)/10 : null,
        ts: last.ts||0, unresolved: !!s.unresolved,
        city: psCityShape(L.extractCities(String(t.name))[0])});
    }
    state.ps = Object.assign({}, state.ps||{}, {tree: targets, treeAt: Date.now(),
      interval: tree.interval, lastRun: tree.last_run, activeAlerts: tree.active_alerts, err: ''});
    log('pingscope tree: '+targets.length+' probes (' +
      targets.filter((t)=>t.bucket==='core').length+' core / ' +
      targets.filter((t)=>t.bucket==='ftth').length+' FtTH / ' +
      targets.filter((t)=>t.bucket==='fwa').length+' FWA / ' +
      targets.filter((t)=>t.bucket==='cmp').length+' comparison)');
    try {
      const hr = await fetchText(PS_API+'history?days=14', {lane: 'pingscope', headers: PS_HDR, timeout: 20000, raw: true,
        validate: (s)=>{
          try {
            const j=JSON.parse(s); return !!(j && Array.isArray(j.alerts));
          } catch (e) {
            return false;
          }
        }});
      const hist = JSON.parse(hr.txt);
      const myIds = new Set(targets.map((t)=>t.id));
      const seen = state.psSeen||{};
      let opened=0; let closed=0;
      for (const a of (hist.alerts||[])) {
        if (!myIds.has(a.target_id)) continue;
        if (seen[a.id] === undefined) {
          seen[a.id] = a.ended ? 'closed' : 'open';
          if (!a.ended) {
            const tg = targets.find((x)=>x.id===a.target_id);
            ologPush({src: 'psprobe', kind: 'start', id: 'ps'+a.id, region: (tg&&tg.city)?tg.city.n:'',
              txt: 'PingScope probe alert: '+a.name+' - peak loss '+(a.peak_loss!=null?a.peak_loss+'%':'?')});
            opened++;
          }
        } else if (seen[a.id]==='open' && a.ended) {
          seen[a.id] = 'closed';
          const tg = targets.find((x)=>x.id===a.target_id);
          ologPush({src: 'psprobe', kind: 'clear', id: 'ps'+a.id+'c', region: (tg&&tg.city)?tg.city.n:'',
            txt: 'PingScope probe recovered: '+a.name+' (last loss '+a.last_loss+'%)'});
          closed++;
        }
      }
      const ks = Object.keys(seen);
      if (ks.length > 500) for (const k of ks.slice(0, ks.length-500)) delete seen[k];
      state.psSeen = seen;
      state.ps.seen = seen;
      state.ps.histAt = Date.now();
      if (opened||closed) log('pingscope history: '+opened+' alert(s) opened / '+closed+' recovered');
    } catch (e) {
      log('pingscope history skip ('+e.message+')');
    }
  } catch (e) {
    state.ps = Object.assign({}, state.ps||{}, {err: e.message});
    log('pingscope fail ('+e.message+')');
  }
}
async function laneSmoke() {
  await runPool(SMOKE_HOSTS.map((sp)=>async ()=>{
    try {
      const r = await fetchText(sp.page, {lane: 'smokeping', raw: true, timeout: 9000});
      const h2 = r.txt.match(/class="panel-heading[\s\S]{0,400}?<h2[^>]*>([\s\S]{1,120}?)<\/h2>/);
      const probe = h2 ? decode(h2[1].replace(/<\/?[a-z]+>/gi, '')).replace(/^.*?\bfrom\s+/i, '').trim() : '';
      state.smoke = state.smoke||{};
      const tgtRe = new RegExp('NLISP\\/'+(sp.tgt||'ODIDONL')+'_last_', 'i');
      state.smoke[sp.id] = Object.assign({}, (state.smoke||{})[sp.id]||{},
          {probe, ok: tgtRe.test(r.txt), when: Date.now()});
      log('smokeping '+sp.id+': probe '+(probe||'?')+' · target NLISP.'+(sp.tgt||'ODIDONL')+' alive'+(sp.cmp?' (comparison)':''));
    } catch (e) {
      state.smoke = state.smoke||{};
      state.smoke[sp.id] = Object.assign({}, (state.smoke||{})[sp.id]||{}, {ok: false, err: e.message, when: Date.now()});
      log('smokeping page check '+sp.id+' fail ('+e.message+')');
    }
  }), 2);
}
/* v12.6 fiber lane: Freedom Internet outage RSS (machine-readable fiber-layer
   feed). Freedom rides on KPN Netwerk NL (WBA/ODF) + Reggefiber (ON-NL), the
   same upstream layer Odido uses, so official incidents appear here with
   begin/end times before community topics spike. KPN/Reggefiber-layer items
   become outage-log events (region "Fiber layer") with 30-day repeat counting. */
async function laneFiber() {
  try {
    const r = await fetchText(FREEDOM_RSS_URL, {lane: 'fiber-rss', raw: true, timeout: 15000,
      validate: (s)=>/<rss[\s\S]*<item/i.test(s.slice(0, 5000))});
    const items = L.parseFreedomRss(r.txt);
    const prev = (state.fib && Array.isArray(state.fib.items)) ? state.fib.items : [];
    const prevIds = new Set(prev.map((x)=>x.id));
    let started = 0;
    for (const it of items) {
      if (prevIds.has(it.id) || !it.when) continue;
      if (Date.now()-it.when > 3*86400e3) continue; // only fresh items become events
      if (it.layer==='kpn' || it.layer==='reggefiber') {
        ologPush({src: 'fiber', kind: 'start', id: 'fib'+it.id, region: 'Fiber layer',
          txt: '['+(it.cat||'storing')+'] '+it.title+' ('+it.layer+' layer via Freedom RSS)'});
        started++;
      }
    }
    state.fib = {items: items.slice(0, 14), when: Date.now(), err: '', via: r.via};
    log('fiber rss: '+items.length+' item(s)'+(started ? ', '+started+' new KPN/Reggefiber-layer event(s)' : ''));
  } catch (e) {
    state.fib = Object.assign({}, state.fib||{}, {err: String(e.message||e).slice(0, 160), when: Date.now()});
    log('fiber rss fail ('+(e&&e.message||e)+')');
  }
}
/* v12.6 discovery lane: the inSided sitemap lists every topic URL with a
   <lastmod> date. Topics that never appear in /activity/recent (solved on
   arrival, low traffic, moved) are still caught: any recent URL whose numeric
   id is unknown becomes a stub topic that the deep scan grows into a full
   card. Discovery is capped by lastmod (36 h) so the pass stays small. */
async function laneSitemap() {
  try {
    const r = await fetchText(SITEMAP_URL, {lane: 'sitemap', raw: true, timeout: 25000,
      validate: (s)=>/<urlset/i.test(s.slice(0, 2000))});
    const cutoff = Date.now()-SITEMAP_MAX_AGE;
    const entries = [];
    for (const m of r.txt.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*(?:<lastmod>([^<]+)<\/lastmod>\s*)?<\/url>/g)) {
      const lm = m[2] ? Date.parse(m[2]) : 0;
      if (lm && lm >= cutoff) entries.push({url: m[1], lm});
    }
    let added = 0;
    for (const e of entries) {
      const idm = String(e.url).match(/-(\d{4,8})$/);
      if (!idm) continue;
      const id = idm[1];
      if (state.topics[id] || MEGA_URLS.some((mm)=>mm.id===id)) continue;
      const slug = String(e.url).split('/').pop()||'';
      const title = L.titleCaseNL(slug.replace(/-\d+$/, '').replace(/-/g, ' '));
      const stub = {id, title, url: L.safeUrl(e.url), board: '', author: '',
        excerpt: 'newly discovered via the community sitemap (lastmod '+new Date(e.lm).toISOString().slice(0, 10)+')',
        replies: 0, views: 0, solved: false, question: false, unanswered: false,
        lastAct: e.lm, firstSeen: Date.now(), mega: false, stub: true,
        announce: ANNOUNCE_RE.test(title)};
      stub.outage = L.classifyOutage({title, excerpt: '', board: '', mega: false});
      stub.sym = L.classifySymptom(title);
      stub.mo = L.moFlags(title);
      stub.tags = [...new Set([stub.sym, ...L.symptomTags(title)])].filter((k)=>k!=='misc');
      mergeTopic(stub);
      added++;
    }
    state.disc = {at: Date.now(), recent: entries.length, added};
    log('sitemap discovery: '+entries.length+' recent url(s), '+added+' new topic stub(s) queued for deep scan');
  } catch (e) {
    log('sitemap discovery fail ('+(e&&e.message||e)+')');
  }
}
/* v12.4: probe the Mijn Odido portal itself. The portal sits behind Akamai, so
   403/429/503 from a GitHub datacenter IP is a bot wall, NOT an outage - only
   HTTP 5xx (after the retry) or a network error counts as a DOWN verdict. The
   verdict corroborates the community-driven portal signal in main(): it can
   raise the outage level to 2 (start event) but never lower it. */
async function laneMijnPortal() {
  let verdict = 'unknown'; let status = 0; let note = '';
  try {
    const r = await timedFetch('https://mijn.odido.nl/', 12000, {accept: 'text/html'});
    status = r.status;
    if (r.ok) verdict = 'up';
    else if (status===403||status===429||status===503) verdict = 'botwall'; // Akamai challenge - no signal either way
    else if (status>=500) verdict = 'down';
    else verdict = 'up'; // 4xx (302 follows; login page is a healthy 200)
  } catch (e) {
    verdict = 'unreachable'; note = e.message;
  }
  state.moProbe = {verdict, status, note, when: Date.now()};
  srcTick('mijn-portal', verdict==='up'||verdict==='botwall', note||('HTTP '+status+' ('+verdict+')'));
  log('mijn odido portal probe: '+verdict+(status?' (HTTP '+status+')':'')+(note?' - '+note:''));
  return verdict;
}
/* deep scan: solution capture + full-text classification for changed/important topics.
   v12.6: deep scan candidates from the sitemap discovery lane always get one
   full scan so the stub grows into a classified topic (or gets dropped when the
   URL turns out to be a poll/announcement). */
function scanCandidates() {
  const list = Object.values(state.topics).filter((t)=>{
    if (t.mega) return false;
    if ((t.scanFails||0)>=3 && t.scanParkedReplies===t.replies) return false;
    if (t.stub && !t.deepAt) return true; // sitemap-discovered stubs: scan once
    if (t.solved && !t.solution) return true;
    if (!t.deepAt) return !!(t.outage&&t.outage.yes) || ['drops', 'down', 'unstable', 'signal', 'slow', 'tv', 'fwa', 'mobile', 'klik', 'delivery'].includes(t.sym);
    if (t.replies > (t.scanReplies||0) && Date.now()-t.deepAt > 6*3600e3) {
      return !!(t.outage&&t.outage.yes);
    }
    return false;
  });
  const prio = (t)=>{
    let s = 0;
    if (t.solved && !t.solution) s += 400;
    if (t.outage&&t.outage.strong) s += 300; else if (t.outage&&t.outage.yes) s += 200;
    if (t.stub) s += 80; // discovery stubs: fresh URLs, cheap win for completeness
    if (t.scanReplies!=null && t.replies>t.scanReplies) s += Math.min(120, (t.replies-t.scanReplies)*20);
    s += Math.max(0, 150 - (Date.now()-(t.lastAct||0))/60000);
    return s;
  };
  return list.sort((a, b)=>prio(b)-prio(a));
}
async function laneDeepScan(geoQ) {
  let n = 0; let fails = 0;
  for (const t of scanCandidates()) {
    if (n >= DEEPSCAN || fails >= 3 || timeLeft() < 25000) break;
    try {
      const u = t.url+(t.url.includes('?')?'&':'?')+'sort=mostRecentFirst';
      const r = await fetchText(u, {lane: 'deepscan', validate: (s)=>/qa-topic-post-box|post__content/.test(s)});
      const res = parseTopicHtml(r.txt, u);
      const cur = state.topics[t.id];
      if (res.posts && res.posts.length) storeReplies(cur, res);
      if (res.solution && !cur.solution) {
        cur.solution = res.solution; log('solution captured on #'+t.id+': '+res.solution.author+(res.solution.staff?' (staff)':''));
      }
      deepEnrich(cur, res, geoQ);
      cur.scanFails = 0; fails = 0;
      log('scanned #'+t.id+(res.nPosts?' ('+res.nPosts+' posts)':'')+(cur.streets&&cur.streets.length?' streets: '+cur.streets.slice(0, 2).join(', '):''));
    } catch (e) {
      t.scanFails = (t.scanFails||0)+1; fails++;
      log('scan fail #'+t.id+': '+e.message);
    }
    if (fails<3) t.scanParkedReplies = t.replies;
    n++;
  }
  if (n) log('deep scan: '+n+' topic page(s) parsed');
}

/* ---------------- output ---------------- */
function stripItem(t, withReplies) {
  const c = Object.assign({}, t);
  delete c._docCache; delete c._s; delete c._and; delete c.scanFails;
  if (!withReplies) delete c.repliesData;
  return c;
}
/* stable fingerprint of everything the dashboard renders. Volatile fields (run
   ids, generated timestamps, log tail, PingScope latency jitter, RIPE peer
   jitter, scan bookkeeping) are excluded, so a quiet 5-minute cycle produces a
   byte-identical fingerprint: no data file is rewritten -> nothing staged ->
   no commit -> no Pages build. Real changes (replies, outage events, tracker
   flips, grid starts/clears, probe alerts) always alter the fingerprint. */
function stableSig(topics, geo) {
  const tpart = topics.map((t)=>[t.id, t.lastAct, t.replies, t.solved?1:0, t.sym,
    (t.tags||[]).join(','), (t.outage&&t.outage.yes)?(t.outage.strong?'S':'y'):'-',
    t.megaState ? t.megaState.st+'|'+t.megaState.dateTxt : '',
    t.solution ? String(t.solution.text||'').slice(0, 120) : '',
    (t.cities||[]).map((x)=>x.name).join(','),
    (t.zips||[]).join(','),
    t.firstSeen,
    t.mo&&t.mo.hit ? (t.mo.outage?'o':'')+(t.mo.login?'l':'') : ''].join('~'));
  const srcPart = (st)=>Object.keys(st||{}).sort().map((k)=>k+':'+(st[k].state||'')+':'+String(st[k].note||'').slice(0, 60)).join('|');
  const pwrPart = Object.keys(state.pwr||{}).sort().map((k)=>{
    const s = state.pwr[k]||{};
    return k+':'+(s.state||'')+':'+Object.keys(s.outages||{}).sort().join(',')+':'+Object.keys(s.placeOutages||{}).length;
  }).join('|');
  return JSON.stringify({
    t: tpart,
    olog: state.olog.map((e)=>[e.at, e.src, e.kind, e.region, String(e.txt||'').slice(0, 90)].join('~')),
    mega: state.mega, fw: state.fw,
    ext: srcPart(state.ext), ext2: srcPart(state.ext2), pwr: pwrPart,
    off: ((state.off&&state.off.entries)||[]).map((e)=>(e.vers||[]).join('+')).sort(),
    ps: ((state.ps&&state.ps.tree)||[]).map((x)=>[x.id, x.unresolved?1:0, (x.loss!=null&&x.loss>=15)?1:0].join('~')),
    ripe: state.ripe ? ODIDO_ASNS.map((a)=>{
      const r = state.ripe[a.id];
      return r ? [a.id, r.p4, (r.v4>=Math.ceil(0.9*(r.vT||r.v4)))?'ok':'low'].join('~') : '';
    }).join('|') : '',
    mo: state.mo||{login: 0, outage: 0},
    moProbe: state.moProbe ? [state.moProbe.verdict, state.moProbe.status].join('~') : '',
    smoke: Object.keys(state.smoke||{}).sort().map((k)=>k+':'+(state.smoke[k].ok?1:0)+':'+(state.smoke[k].probe||'')).join('|'),
    fib: ((state.fib&&state.fib.items)||[]).map((x)=>String(x.id||'').slice(0, 60)+':'+(x.when||0)).sort().join('|'),
    geo: Object.keys(geo).sort().join(','),
  });
}
function writeOutputs(durationMs, stats) {
  fs.mkdirSync(HIST, {recursive: true});
  const all = Object.values(state.topics).sort((a, b)=>(b.lastAct||0)-(a.lastAct||0)).slice(0, 600);
  const topics = all.map((t, i)=>stripItem(t, i<150));
  const geo = {};
  try {
    Object.assign(geo, JSON.parse(fs.readFileSync(path.join(DATA, 'geo.json'), 'utf8')));
  } catch (e) {}
  const now = Date.now();
  state.cycle++;
  const changedTopics = topics.filter((t)=>t.updated||t.bumped||t.firstSeen>now-durationMs).length;
  // fingerprint skip: compare against the signature stored with the last
  // committed snapshot; identical -> keep every data file untouched (quiet
  // cycle). HEARTBEAT (v12.5): force a rewrite at least every 30 min so the
  // dashboard's "checked X min ago" stays truthful while the workflow is alive
  // (was 12 h - users read the quiet skip as "syncing is broken"). Worst case
  // ~2 heartbeat commits/hour = far under the Pages build rate limit.
  const sig = stableSig(topics, geo);
  let prevSig = {sig: '', at: 0, changeAt: 0};
  try {
    prevSig = JSON.parse(fs.readFileSync(path.join(DATA, '.sig.json'), 'utf8'));
  } catch (e) {}
  const quiet = sig===prevSig.sig;
  const lastChangeMs = quiet ? (prevSig.changeAt||prevSig.at||now) : now;
  if (fs.existsSync(path.join(DATA, 'state.json')) && quiet && now-(prevSig.at||0) < 30*60e3) {
    log('no meaningful change vs last committed snapshot - data files untouched (no commit, no Pages build)');
    return {changed: false, changedTopics: 0, newEvents: 0, lastChangeMs};
  }
  const snapshot = {
    version: VERSION,
    generatedAt: new Date(now).toISOString(),
    generatedMs: now,
    runId: process.env.GITHUB_RUN_ID||('local-'+now),
    durationMs,
    stateCycle: state.cycle,
    lastGoodAt: state.lastGoodAt || now,
    lastChangeMs, // when the last MEANINGFUL change was committed (vs this heartbeat)
    topics,
    ext: state.ext, ext2: state.ext2, off: state.off, fw: state.fw,
    pwr: state.pwr, mega: state.mega, olog: state.olog,
    mo: state.mo||{login: 0, outage: 0},
    moProbe: state.moProbe||null,
    geo,
    ripe: state.ripe||null,
    ps: state.ps||null,
    smoke: state.smoke||{},
    fib: state.fib||null,
    disc: state.disc||null,
    netTs: now,
    log: logBuf,
    stats,
  };
  fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify(snapshot));
  // durable event log (append-only; dedupe against the previous tail)
  let prior = [];
  try {
    prior = fs.readFileSync(path.join(DATA, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).slice(-500);
  } catch (e) {}
  const priorKeys = new Set(prior.map((l)=>{
    try {
      return JSON.parse(l).k;
    } catch (e) {
      return null;
    }
  }));
  const add = newEvents.filter((e)=>!priorKeys.has(e.k)).map((e)=>JSON.stringify(e));
  fs.writeFileSync(path.join(DATA, 'events.jsonl'), prior.concat(add).join('\n')+'\n');
  // rolling hourly history (72 files kept) - written only on change so it can
  // never trigger a commit on its own
  const d = new Date();
  const pad = (x)=>String(x).padStart(2, '0');
  const hname = 'snap-'+d.getUTCFullYear()+pad(d.getUTCMonth()+1)+pad(d.getUTCDate())+'-'+pad(d.getUTCHours())+'.json';
  fs.writeFileSync(path.join(HIST, hname), JSON.stringify({
    at: now,
    topics: topics.slice(0, 80).map((t)=>({id: t.id, t: t.title, sym: t.sym, tags: (t.tags||[]).slice(0, 4),
      out: !!(t.outage&&t.outage.yes), reg: t.region&&t.region.name, rep: t.replies, act: t.lastAct})),
    olog: state.olog.slice(0, 80),
  }));
  try {
    const files = fs.readdirSync(HIST).filter((f)=>f.startsWith('snap-')).sort();
    for (const f of files.slice(0, Math.max(0, files.length-72))) fs.unlinkSync(path.join(HIST, f));
  } catch (e) {}
  fs.writeFileSync(path.join(DATA, 'last-run.json'), JSON.stringify({
    when: new Date(now).toISOString(), durationMs, version: VERSION,
    ok: (stats.feeds||0)>0 || Object.keys(SRC).some((k)=>SRC[k].ok>0),
    changed: changedTopics>0 || add.length>0,
    topics: topics.length, newEvents: add.length, sources: SRC,
  }, null, 2));
  fs.writeFileSync(path.join(DATA, '.sig.json'), JSON.stringify({sig, at: now, changeAt: lastChangeMs}));
  log('snapshot written: '+topics.length+' topics, '+changedTopics+' changed, '+add.length+' new event(s)');
  return {changed: true, changedTopics, newEvents: add.length};
}

/* ---------------- selftest mode (offline parse check against saved pages) ---------------- */
if (process.argv[2]==='selftest') {
  const files = process.argv.slice(3);
  let topics = [];
  for (const f of files) {
    const html = fs.readFileSync(f, 'utf8');
    if (/qa-topic-block/.test(html)) {
      const arr = parseFeedHtml(html, {});
      topics = topics.concat(arr);
      console.log(f+': '+arr.length+' topics parsed');
    } else {
      const res = parseTopicHtml(html, 'https://community.odido.nl/x?sort=mostRecentFirst');
      console.log(f+': '+res.nPosts+' posts, solution='+(res.solution?'yes':'no')+', title='+res.title.slice(0, 60));
      const t = {id: 'test', title: res.title||'test', excerpt: '', board: '', url: '', mega: false, sym: 'misc'};
      deepEnrich(t, res, []);
      console.log('  deep sym='+t.sym+' tags='+JSON.stringify((t.tags||[]).slice(0, 6))+' zips='+JSON.stringify(t.zips)+' cities='+(t.cities||[]).map((c)=>c.name));
    }
  }
  const dist = {};
  for (const t of topics) dist[t.sym] = (dist[t.sym]||0)+1;
  console.log('symptom distribution:', JSON.stringify(dist));
  const misc = topics.filter((t)=>t.sym==='misc').map((t)=>t.title.slice(0, 60));
  console.log('misc titles (classification gaps to tune):');
  misc.slice(0, 20).forEach((t)=>console.log('  - '+t));
  process.exit(0);
}

/* ---------------- main ---------------- */
async function main() {
  loadPrev();
  const stats = {};
  const geoQ = [];
  const t0 = Date.now();
  let portalVerdict = 'unknown'; // v12.4 mijn.odido.nl probe verdict
  // ALL lanes in parallel - one run = one complete sync of every provider
  // (no rotation: nothing waits for the next cycle, so the JSON is always current)
  await Promise.allSettled([
    laneFeeds().then((r)=>{
      stats.feeds = r.n; r.geoQ.forEach((q)=>geoQ.push(q));
    }),
    laneMegathreads(),
    laneOfficialUpdates(),
    laneTrackers('ext', EXT_SOURCES, 'tracker'),
    laneTrackers('ext2', EXT2_SOURCES, 'supplier'),
    laneGrid().then(()=>{
      GEO_QUEUE.forEach((q)=>geoQ.push(q));
    }),
    laneFirmware(),
    laneRipe(),
    lanePingScope(),
    laneSmoke(),
    laneFiber(),
    laneSitemap(),
    laneMijnPortal().then((v)=>{
      portalVerdict = v;
    }),
  ]);
  const anyOk = (stats.feeds||0)>0 || Object.keys(SRC).some((k)=>SRC[k].ok>0);
  if (anyOk) state.lastGoodAt = Date.now();
  // v12.5 crash-proof post phase: every step is guarded so a single failure can
  // no longer abort the run before the snapshot is committed (the root cause of
  // multi-hour staleness when a lane or a write threw mid-run).
  try {
    await laneDeepScan(geoQ);
  } catch (e) {
    log('deep scan lane aborted ('+(e&&e.message||e)+') - partial data is kept');
  }
  try {
    // v12.3/v12.4: aggregate the portal-health signal over the merged topic store.
    // A probe DOWN verdict raises the outage level to 2 (corroboration -> start
    // event); Akamai bot walls never do. Transitions are logged before the snapshot.
    const moSig = L.mijnOdidoSignal(Object.values(state.topics));
    if (portalVerdict==='down') moSig.outage.level = Math.max(moSig.outage.level, 2);
    moApply(moSig);
  } catch (e) {
    log('portal-health aggregate skipped ('+(e&&e.message||e)+')');
  }
  try {
    // geocode the newest evidence (PDOK direct, budgeted) so region matching works client-side
    await geocodeAll(geoQ);
  } catch (e) {
    log('geocode pass skipped ('+(e&&e.message||e)+')');
  }
  stats.durationMs = Date.now()-t0;
  let out;
  try {
    out = writeOutputs(stats.durationMs, stats);
  } catch (e) {
    console.error('snapshot write failed:', e&&e.message||e);
    // emergency minimal snapshot: the workflow must always have something fresh
    // to commit, otherwise the dashboard keeps showing an old "updated" time.
    try {
      const tNow = Date.now();
      fs.mkdirSync(DATA, {recursive: true});
      fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({
        version: VERSION, generatedAt: new Date(tNow).toISOString(), generatedMs: tNow,
        runId: process.env.GITHUB_RUN_ID||('local-'+tNow), durationMs: stats.durationMs,
        stateCycle: state.cycle, lastGoodAt: state.lastGoodAt||tNow, lastChangeMs: tNow,
        topics: Object.values(state.topics).sort((a, b)=>(b.lastAct||0)-(a.lastAct||0)).slice(0, 600)
          .map((t, i)=>stripItem(t, i<150)),
        ext: state.ext, ext2: state.ext2, off: state.off, fw: state.fw, pwr: state.pwr,
        mega: state.mega, olog: state.olog, mo: state.mo||{login: 0, outage: 0},
        moProbe: state.moProbe||null, geo: {}, ripe: state.ripe||null, ps: state.ps||null,
        smoke: state.smoke||{}, fib: state.fib||null, disc: state.disc||null, netTs: tNow, log: logBuf, stats}));
      out = {changed: true, changedTopics: 0, newEvents: 0};
      console.log('emergency minimal snapshot written after full-write failure');
    } catch (e2) {
      console.error('emergency snapshot also failed:', e2&&e2.message||e2);
      out = {changed: false, changedTopics: 0, newEvents: 0};
    }
  }
  logBuf.forEach((l)=>console.log(l));
  console.log(out.changed
    ? 'data CHANGED -> workflow will commit ('+out.changedTopics+' changed topic(s), '+out.newEvents+' new event(s))'
    : 'no change -> workflow will skip the commit (zero Pages builds on quiet cycles)');
  console.log('done in '+(stats.durationMs/1000).toFixed(1)+'s');
}
main().catch((e)=>{
  // last-resort guard: never exit non-zero for post-lane issues - a failed run
  // skips the commit and the dashboard goes stale for hours.
  console.error('FATAL', e);
  process.exit(1);
});
