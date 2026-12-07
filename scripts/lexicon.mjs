/* lexicon.mjs - shared classification & extraction core for the GitHub Actions fetcher (v12.6).
   GENERATED from the monitor HTML (v12.2) so the server-side classifier and the
   browser-side classifier are byte-for-byte the same rules (single source of truth):
   run scripts/build in the sandbox to regenerate after editing the HTML.
   Browser-only dependencies (DOM, localStorage, fetch) were patched out:
   - docFrom(...) body text -> htmlToText()
   - geoQueueZip(...)       -> GEO_COLLECT push (fetcher geocodes via PDOK afterwards) */

export const GEO_COLLECT = [];

const OUTAGE_RE = [
  /\bstoring(en|s)?\b/i, /\buitval\b/i, /\buitgevallen\b/i, /\bverstoring\b/i,
  /\bgeen\s+(internet|verbinding|signaal|bereik|netwerk|tv|telefoon)\b/i,
  /\b(is\s+|zit\s+|ligt\s+)?(helemaal\s+)?down\b/i, /\b(ligt|zit|valt)\s+(eruit|weg)\b/i,
  /\bhelemaal\s+plat\b/i, /\bdowntime\b/i, /\bniet\s+(bereikbaar|beschikbaar)\b/i,
  /\blandelijk(e)?\s+storing\b/i, /\binternet\s+(ligt|zit)\b/i, /\bno\s+(internet|connection|signal)\b/i,
  /\bgeen\s+(4g|5g)\b/i, /\bverbindingsproblemen\b/i, /\bverbreek(t)?\b/i, /\boffline\b/i,
  /\bprobleme(n)?\s+(met\s+(de\s+|mijn\s+|het\s+)?|bij\s+)?(internet|verbinding)\b/i, // "Problemen Internet verbinding van Internet + TV"
  /\bgeen\s+(connectie|ontvangst|wlan|internetverbinding|netwerk)\b/i, /\bverbinding\s+(is\s+)?weg\b/i,
  /\b(internet|verbinding)\s+werkt\s+niet\b/i, /\binternet\s+doet\s+het\s+niet\b/i,
  /\b(internet|verbinding|netwerk|glasvezel|tv|voip|telefonie|internetverbinding)\b[^.!]{0,44}\bwerkt\s+niet\b/i,
  /\b(internet|tv|telefoon|voip|zenders?)\b[^.!]{0,40}\bdoe(t|n)\s+het\s+niet\b/i,
  /\bisra\s?punt\b/i,
  /* v11 wholesale/transport layer: a KPN WBA/ODF outage or Reggefiber fault is
     reported in community topics by these exact words - counts as an outage signal */
  /\breggefiber\b/i, /\b(wba|odf)\s+(storing|uitval|outage|issue|probleem)/i,
  /\bkpn\s+(wholesale|wba|odf|netwerk)\b/i, /\btransport\s+(storing|uitval|netwerk)\b/i,
];

/* Symptom taxonomy: FIRST match wins for the primary symptom (most specific first).
   "wegvallend internet" (drops) is deliberately separated from a total outage.
   unstable = connection keeps dropping/re-syncing; signal = weak/bad signal quality.
   short = label used in the symptom filter chips. */
const SYMPTOMS = [
  {k: 'comp', short: 'Compensation', l: 'Compensation / outage aftermath', re: [
    /\bcompensatie\b/i, /\bvergoeding\b/i, /\bcompenseren\b/i, /\bcompensation\b/i]},
  {k: 'billing', short: 'Billing', l: 'Billing / contract / cancellation', re: [
    /\bfactuur/i, /\bbetal/i, /\bincasso\b/i, /\bopzeg/i, /\bverleng/i,
    /\bcontract\b/i, /\babonnement/i, /\bklacht\b/i,
    /\bboete\b/i, /\btarief\b/i, /\bprijsverhoging\b/i, /\bvriendenvoordeel\b/i,
    /\bcancel\b/i, /\bcancell?ation/i, /\brefund\b/i, /\bmoving\s+abroad/i, /\bverhuis\b/i]},
  {k: 'app', short: 'App', l: 'App / online service', re: [
    /\b(tv-?app|odido\s?app|veilig\s+online|kijk\s?app|npo\s+start|webversie|apple\s?tv)\b/i,
    /\bapp(s?|licatie)\s+(werkt|crasht|blijft|start|opent|niet|geblokkeerd)/i,
    /\bstream(en|t)?\s+niet\b/i]},
  {k: 'device', short: 'Swap', l: 'Device swap / upgrade / return', re: [
    /\bomruil/i, /\bruil(en|t)?\s+(in|om|hem|die|mijn)/i, /\bretour\b/i, /\bterugsturen?\b/i,
    /\bnieuwe?\s+modem\s+(aanvragen|krijgen|bestellen)/i, /\bupgrade\b/i, /\bswap\b/i,
    /* v12.2: order threads that are really about swapping hardware cluster here
         ("order threads get sorted into modem swaps") - swap wording outranks the
         plain order/delivery tags below because FIRST match wins */
    /\bmodem\s+(ruil|swapp|wissel|omruil)/i, /\brouter\s+(ruil|swapp|wissel)/i,
    /\b(modem|router|mediabox|kastje)\s+(moet|wordt)\s+(vervangen|geruild)\b/i,
    /\bdead\s?on\s?arrival\b/i, /\bdoa\b/i]}, // "Telefoon dead on arrival"
  {k: 'drops', short: 'Drops out', l: 'Internet drops out', re: [
    /\bvalt?\s+(steeds|vaak|elke|regelmatig|dan|wel\s+eens|continu|het\+hele)?[^.]{0,32}\b(weg|uit|eraf|er\s+uit)\b/i,
    /\bwegvallend/i, /\buitval\b/i, /\bhak(t|en)?\s+eruit/i, /\bverbreek(t|en)?\b/i,
    /\bkorte\s+onderbreking/i, /\b(micro-)?onderbreking(en)?\b/i, // "micro-onderbrekingen", "20s sessie-drops"
    /\b(sessie|session)[\s-]?drops?\b/i, /\bdisconnect/i,
    /\bvalt\s+(de\s+)?(internet|verbinding|wifi|tv)\b/i,
    /\binternet\s+valt\b/i, /\bverbind(ing)?\s+valt\s+weg\b/i, /\bgoes\s+down\b/i,
    /\btellen?\s+weg\b/i]}, // "verbinding valt soms 4 tellen weg"
  {k: 'down', short: 'No internet', l: 'No internet (total outage)', re: [
    /\bgeen\s+(internet|verbinding|netwerk|data)\b/i, /\b(ligt|zit)\s+(eruit|plat)\b/i,
    /\b(helemaal\s+)?down\b/i, /\bhelemaal\s+plat\b/i, /\bno\s+internet\b/i, /\boffline\b/i,
    /\bstoring(en)?\b/i, /\buitgevallen\b/i, /\bniet\s+beschikbaar\b/i,
    /\bprobleme(n)?\s+(met\s+(de\s+|mijn\s+|het\s+)?|bij\s+)?(internet|verbinding)\b/i]},
  {k: 'unstable', short: 'Unstable', l: 'Unstable connection', re: [
    /\binstabiel(e)?\b/i, /\bwisselend(e)?\b/i, /\bschommel(t|en|end)?\b/i,
    /\b(verbinding|internet|netwerk|wifi|tv|signaal)\s+haper/i, /\bcontinu\s+herstart/i,
    /\bopnieuw\s+(verbinding\s+)?(maken|verbinden|zoeken)\b/i, /\bsteeds\s+opnieuw\b/i,
    /\bverbinding\s+(zoekt|blijft|hokt|valt\s+wel\s+weg\s+en\s+komt)\b/i, /\bpakketverlies\b/i,
    /\bunstable\b/i, /\bfluctuat/i, /\bdisconnects?(\s+constantly)?\b/i]},
  {k: 'signal', short: 'Bad signal', l: 'Weak / bad signal', re: [
    /\b(slecht|zwak|matig|heel\s+weinig)\s+signaal\b/i, /\bsignaal\s+(is\s+|staat\s+)?(slecht|zwak|matig|laag)\b/i,
    /\bbad\s+signal\b/i, /\bweak\s+signal\b/i, /\bsignal\s+(issues|problems|sterkte)\b/i,
    /\bslechte\s+ontvangst\b/i, /\bzoekt\s+signaal\b/i, /\bweinig\s+bereik\b/i]},
  {k: 'slow', short: 'Slow', l: 'Slow speed / lag', re: [
    /\btraag\b/i, /\blangzaam\b/i, /\blage\s+snelheid/i, /\bslechte\s+snelheid/i, /\bspeedtest\b/i,
    /\bhoge\s+ping\b/i, /\bpacket\s+loss\b/i, /\bjitter\b/i, /\blag(y|ging)?\b/i,
    /\bniet\s+de\s+(volle|geleerde|beloofde)\s+snelheid/i, /\bdownload\s+snelheid/i,
    /\bupload(ed|t|s)?\b[^.]{0,30}\b(blijft|valt|slechts|maar|geen|lager|half)\b/i]}, // "Upload blijft op ~1,5 Gbit/s"
  {k: 'wifi', short: 'Wi-Fi', l: 'Wi-Fi coverage / quality', re: [
    /\bwi-?fi\b/i, /\bdraadloos\b/i, /\b5\s?ghz\b/i, /\b2,?4\s?ghz\b/i, /\bmesh\b/i,
    /\bwifi\s+plus\b/i, /\bversterker\b/i, /\bextender\b/i, /\bwap\b/i, /\bsignaalsterkte\b/i,
    /\bwlan\b/i]},
  {k: 'tv', short: 'TV', l: 'TV / Mediabox', re: [
    /\bmediabox\b/i, /\bzwart\s+beeld/i, /\bbeeld\s+(weg|uit|vast|hapt)/i, /\bhaper/i,
    /\bpixels?\b/i, /\bontvanger\b/i, /\bzenders?\s+(weg|niet)\b/i, /\bgeen\s+tv\b/i,
    /\bafstands?bediening\b/i, // "tv afstandsbediening", "afstandbediening volume knop"
    /\btv\s?(kastje|box|toestel)\b/i, // "TV kastje reageert nergens meer op"
    /\b(kastje|mediabox|ontvanger)\b[^.]{0,26}\breageert\s+(nergens|niet)\b/i,
    /\b(lage|lage)\s+resolutie\b/i]},
  {k: 'voice', short: 'Voice', l: 'Calling / VoIP', re: [
    /\bbellen\b/i, /\bvaste\s+telefoon\b/i, /\bkiestoon\b/i, /\bvoip\b/i, /\btelefoonerie\b/i,
    /\bgesprek(en)?\s+(verbreken|komt|niet)\b/i, /\bnummerherkenning/i, /\broaming/i]},
  {k: 'ipv6', short: 'IPv6', l: 'IPv6 / CGNAT / public IP', re: [
    /\bipv\s?6\b/i, /\bipv4\b/i, /\bcgnat\b/i, /\bds-?lite\b/i, /\bpubliek\s+ip\b/i,
    /\bdubbel\s+nat\b/i, /\bcarrier.?grade\b/i]},
  {k: 'ports', short: 'Ports', l: 'Port forwarding / bridging', re: [
    /\bport\s?(forward|trigger|mapping|open)/i, /\bpoort(en)?\b/i, /\bbridge\s?mode/i,
    /\bexposed\s+host\b/i, /\bdmz\b/i, /\bpoorten?\s+open/i]},
  {k: 'login', short: 'Login', l: 'Login / My Odido', re: [
    /\bkan\s+(niet|nooit)\s+inloggen/i, /\binloggen\s+lukt\b/i, /\bmy\s+odido\b/i, /\bmijn\s+odido\b/i,
    /\bwachtwoord\b/i, /\bportaal\b/i, /\baccount\s+(geblokkeerd|kwijt|opheffen|verwijderen|aanmaken)\b/i,
    /\bgegevens\s+verwijderen/i]},
  /* v12.2 order/delivery & self-install split - corpus follow-up on the recent
     threads: pure order-status threads ("bestelling geplaatst maar nog niet geleverd",
     "track and trace werkt niet") fell in the misc bucket, and Klik&Klaar questions
     had no home. Delivery/install now classify BEFORE the generic order bucket, and
     device-swap wording still outranks both (first match wins). */
  {k: 'delivery', short: 'Delivery', l: 'Delivery / order status / track & trace', re: [
    /\btrack\s*(and|&|\+)?\s*trace\b/i, /\btracktrace\b/i,
    /\bgeleverd\b/i, /\bbezorg(d|t)\b/i, /\bpakket(je)?\b/i,
    /\b(mijn|de)\s+bestelling\b/i, /\bbestelling\s+(geplaatst|status|niet|wel|is|komt)\b/i,
    /\bstatus\s+van\s+(mijn|de)\s+bestelling\b/i, /\bleveringsstatus\b/i,
    /\bwanneer\s+wordt\s+(mijn|de|het)?\s?(bestelling|modem|router|pakket|apparatuur)\b/i,
    /\bbesteld?\s+(maar|op|nog)\b/i, /\b(order|delivery)\s+status\b/i]},
  {k: 'klik', short: 'Klik&Klaar', l: 'Klik&Klaar (self-install)', re: [
    /\bklic?k\s*(?:en|\+|&|%26)?\s*klaar\b/i, /\bklic?k-?klaar\b/i, // "Klik&Klaar" + German spelling "Klick&Klaar" seen in the community
    /\bzelf\s+installeren\b/i, /\bzelfinstallatie\b/i, /\binstallatie(gids|handleiding)\b/i]},
  {k: 'order', short: 'Install', l: 'Order / installation / moving', re: [
    /\binstallat/i, /\baansluit/i, /\bverhuis/i, /\blevering\b/i, /\bbestelling\b/i, /\bmonteur\b/i,
    /\bactivatie\b/i, /\bactivere/i, /\bnieuwe\s+(modem|router|aansluiting)\b/i,
    /\boverstap/i, /\bregistrat/i, /\bregistreren?\b/i, // "Overstapservice", "Registratie ONT", "Zaram ... registreren"
    /\b(ont|ntu)\b/i, // fiber terminal equipment topics
    /\bregistreer(t|en|ing|atie)?\b/i]}, // "eigen modem registreren", "Zaram registreren"
  {k: 'fwa', short: 'FWA / 5G home', l: 'FWA / Internet via 5G', re: [
    /\bfwa\b/i, /\bfixed\s+wireless/i, /\b5g\s+thuis\b/i, /\b5g\s+(box|internet)\b/i,
    /\binternet\s+via\s+(het\s+)?(5g|mobiel(e)?\s+netwerk)\b/i, /\bmobiel(e)?\s+internet\s+thuis\b/i,
    /\binternet\s+(via|over)\s+5g\b/i, /\bdraadloos\s+internet\b/i, /\bthuisinternet\s+5g\b/i,
    /* v12.5 FWA vocabulary widened - "Thuisinternet", the old "T-Mobile Thuis"
       product and antenna wording fell outside the old bucket */
    /\bthuisinternet\b/i, /\bthuis\s+internet\b/i, /\binternet\s+thuis\b/i,
    /\b(t-mobile|tmobile)\s+thuis\b/i, /\b(externe?n?|buiten)\s+antennes?\b/i,
    /\binternet\s+in\s+(een\s+)?huis\b/i, /\b4g\s+thuis\b/i, /\b(5g|4g)\s+antenne\b/i]},
  {k: 'mobile', short: 'Mobile', l: 'Mobile network / data', re: [
    /\b4g\b/i, /\b5g\b/i, /\bbereik\b/i, /\bmobiel\s+netwerk\b/i, /\bzoek(en|t)?\s+signaal/i,
    /\bsms\b/i, /\bgesprekken?\s+(worden|valt)\b/i, /\bgeen\s+verbinding\s+mobiel\b/i,
    /\besim\b/i, /\bsimkaart\b/i, /\bkoppel/i, /\bbuitenland/i, // "eSIM aanvragen", "multisim koppelt niet", "verbruik buitenland"
    /\b(oppo|iphone|galaxy|pixel|xiaomi|oneplus|motorola|nokia|huawei|find\s?x)\b/i]}, // phone-hardware questions ("OPPO Find X10 Pro 12+512?")
  {k: 'fw', short: 'Firmware', l: 'Firmware / software update', re: [
    /\bfirmware\b/i, /\bsoftware\s?(update|versie)\b/i, /\bge(update|installeerde\s+versie)/i,
    /\bnieuwe\s+versie\b/i, /\bupdate\s+(ge|door|na)\b/i]},
  {k: 'misc', short: 'Other', l: 'Other', re: []},
];

/* v11 wholesale/transport layer detector. WBA (Wholesale Broadband Access) and ODF
   (Optical Distribution Frame) are KPN's wholesale products Odido rides on; Reggefiber
   is the legacy open-fiber operator (merged into KPN Group). A topic naming these has
   its fault UPSTREAM of Odido - L1 script: no modem reset will fix it, check the KPN
   checker (Outages view), compare report spikes and compensation rules apply differently. */
const TRANSPORT_RE = [
  {n: 'WBA', re: /\bwba\b/i, tip: 'Wholesale Broadband Access - KPN wholesale product Odido buys for DSL/fiber'},
  {n: 'ODF', re: /\bodf\b/i, tip: 'Optical Distribution Frame - physical fiber handover in KPN\'s wholesale layer'},
  {n: 'Reggefiber', re: /\breggefiber\b/i, tip: 'open-fiber operator (merged into KPN Group); legacy areas still named Reggefiber'},
  {n: 'KPN net', re: /\bkpn\s+(wholesale|wba|odf|netwerk|net)\b/i, tip: 'KPN network/wholesale layer named as the fault location'},
  /* v12.5 FTTH layer entries - plain "glasvezel/fiber" topics had no transport
     grouping at all, so the Fiber & FWA view had nothing to list */
  {n: 'Fiber (FTTH)', re: /\b(glasvezel|glas-?vezel|ftth|fiber|vezelkabel|glaskabel)\b/i,
    tip: 'FTTH layer - fiber-to-the-home; Odido rides open networks (KPN WBA, Reggefiber, ODF) - upstream faults need no modem reset'},
  {n: 'GPON/ONT', re: /\b(gpon|ont|ftu|xs4all)\b/i,
    tip: 'GPON/ONT/FTU - fiber terminal equipment layer (the box where the glass terminates)'},
];
function detectTransport(hay) {
  return TRANSPORT_RE.filter((x)=>x.re.test(String(hay||'')));
}

/* Device models (Zyxel routers T-series + TV boxes / apps) */
const DEV_T = /\bT-?\s?(50|54|55|56|65|75)\b/i;
function detectDevices(hay) {
  const out = [];
  const tm = hay.match(new RegExp(DEV_T.source, 'gi'));
  if (tm) {
    for (const m of tm) {
      const norm = 'T-' + m.replace(/^[\sT-]+/i, '').replace(/\s+/g, '').trim();
      const mm = norm.match(/T-(50|54|55|56|65|75)/);
      if (mm) out.push('T-'+mm[1]);
    }
  }
  if (/\bmediabox\b/i.test(hay)) out.push('Mediabox');
  if (/\bsmart\s?tv\s?app\b/i.test(hay)) out.push('Smart TV app');
  if (/\b(online\s?tv\s?app|tv\.odido\.nl)\b/i.test(hay)) out.push('Odido Online TV app');
  if (/\bandroid\s?tv\b/i.test(hay)) out.push('Android TV app');
  if (/\bzyxel\b/i.test(hay) && !out.some((x)=>/^T-/.test(x))) out.push('Zyxel (model not named)');
  return [...new Set(out)];
}
/* Firmware version extraction - ALL patterns are context-bound (must sit next to
   firmware/versie/app words or use the Zyxel build-number shape) so that random
   number triples, IPs and speeds in unrelated posts are never read as versions. */
const VER_RES = [
  /(?:firmwareversie|firmware\s*versie|softwareversie|software\s*versie|appversie|app\s*versie|tv[-\s]?menu)[^.\n]{0,28}?(v?\d+(?:\.\d+){1,4})\b/gi,
  /\b(v?\d{1,2}\.\d{2}\([A-Z]{3,5}\.\d+\)[A-Za-z0-9_.]{0,22})/gi, // Zyxel: V1.00(ACJG.1)NR53_b17D0430
  /(?:versies?|versions?|firmware|software|app|update)\s*[:\-]?\s*(v?\d+(?:\.\d+){1,4})\b/gi,
];
function extractVersions(txt) {
  const out = [];
  for (const re of VER_RES) {
    let m; re.lastIndex = 0;
    while ((m = re.exec(txt))) {
      out.push(m[1].replace(/,/g, '.').replace(/^v/i, '').replace(/\.+$/, ''));
    }
  }
  return [...new Set(out)];
}
function verCmp(a, b) {
  const pa = String(a).match(/\d+/g)||[]; const pb = String(b).match(/\d+/g)||[];
  for (let i=0; i<Math.max(pa.length, pb.length); i++) {
    const x = +pa[i]||0; const y = +pb[i]||0;
    if (x!==y) return x-y;
  }
  return String(a).localeCompare(String(b));
}

/* Device topic categorization. A large share of device threads are people ASKING for a new
   modem or asking when they will get one - those must NEVER appear in the firmware changelog.
   Returns "request" | "update" | "issue" | "info" | null. FIRST match wins: request beats
   update so "wanneer krijg ik de nieuwe firmware" is a request, not an update. */
const DEV_REQUEST_RE = [
  /\bwie\s+krijgt\s+(wanneer\s+)?welk(e)?\s+(modem|router|box)\b/i,
  /\bnieuwe?\s+(modem|router|box|mediabox)\b/i,
  /\b(nieuwe|andere)\s+(modem|router|box|mediabox)\s+(aanvragen|krijgen|krijg|willen|wil|gaan|bestellen|moet|nodig)\b/i,
  /\bmodem\s+(aanvragen|vervangen|ruilen|wisselen|laten|toegestuurd|geleverd|krijgen)\b/i,
  /\bwanneer\s+(krijg|krijgen|komt|kom|gaat|gaan)\b/i, /\bkrijg\s+ik\s+(een\s+)?(nieuwe|andere|welk)\b/i,
  /\baanvraag\b/i, /\brequest\b/i, /\bidea(s)?\b/i, /\bidee(n|\u00ebn)?\b/i,
  /\bwil\s+graag\b/i, /\bik\s+zou\s+(graag|willen)\b/i, /\bupgrade\s+(naar|voor|van)\b/i,
  /\bwish\b/i, /\bsuggest(ion|ie)?\b/i, /\bverbetering(en)?\s+voorstellen\b/i, /\bwhen\s+do\s+i\s+get\b/i,
];
const DEV_UPDATE_RE = [
  /\bfirmware\b/i, /\bsoftware\s?(update|versie)\b/i, /\bsoftware-update\b/i,
  /\bupdate\s+(uitgerold|live|doorgevoerd|ge\u00efnstalleerd|wordt|worden|van|naar)\b/i, /\buitgerold\b/i,
  /\bnieuwe\s+versie\b/i, /\bversie\s+\d/i, /\broll\s?out\b/i, /\bchangelog\b/i,
  /\bge\u00efnstalleerd\b/i, /\bgeupdate\b/i, /\bwat\s+is\s+er\s+(nieuw|verbeterd)\b/i, /\brelease\b/i,
  /\bfirmwareversie\b/i, /\bsoftwareversie\b/i, /\bvastgestelde\s+versie\b/i,
];
const DEV_ISSUE_RE = [
  /\b(defect|kapot|crash|loopt\s+vast|herstart(st|en)?|reboots?|restarts?|continu\s+uit)\b/i,
  /\bprobleem\s+met\s+(de\s+|mijn\s+)?(modem|router|mediabox|wifi|box|tv)\b/i,
  /\bwerkt\s+niet\b/i, /\bgeen\s+verbinding\b/i, /\bverbindingsprobleem\b/i, /\bfout(code)?\b/i,
  /\bissue\b/i, /\bfails\b/i, /\bstoring\s+(met|bij)\b/i, /\bkept\s+dropping\b/i,
];
function classifyDeviceKind(hay) {
  if (!DEV_T.test(hay) && !/mediabox|zyxel|tv\s?app|android\s?tv|fire\s?os/i.test(hay)) return null;
  for (const re of DEV_REQUEST_RE) {
    if (re.test(hay)) return 'request';
  }
  // the official TV-update group is authoritative for update announcements
  if (/odido-tv-updates-en-meer/i.test(hay) && DEV_UPDATE_RE.some((re)=>re.test(hay))) return 'update';
  for (const re of DEV_UPDATE_RE) {
    if (re.test(hay)) return 'update';
  }
  for (const re of DEV_ISSUE_RE) {
    if (re.test(hay)) return 'issue';
  }
  return 'info';
}

/* ---------------- symptom classification (deep, multi-tag) ---------------- */
function classifySymptom(hay) {
  for (const s of SYMPTOMS) {
    for (const re of s.re) {
      if (re.test(hay)) return s.k;
    }
  }
  return 'misc';
}
/* ALL symptom kinds that match anywhere in the text - powers the filter chips and
   the per-region symptom breakdown ("categorize for outage / dropout / unstable /
   bad signal etc" - not just one bucket per topic). */
function symptomTags(hay) {
  const out = [];
  for (const s of SYMPTOMS) {
    if (!s.re.length) continue;
    for (const re of s.re) {
      if (re.test(hay)) {
        out.push(s.k); break;
      }
    }
  }
  return out;
}
function symLabel(k) {
  const s = SYMPTOMS.find((x)=>x.k===k); return s ? s.l : k;
}

// Outage classification on title + excerpt + board
function classifyOutage(item) {
  const hay = (item.title+' '+item.excerpt+' '+item.board).toLowerCase();
  if (item.mega) return {yes: true, strong: true, why: 'official outage megathread'};
  let hits = 0;
  for (const re of OUTAGE_RE) {
    if (re.test(hay)) hits++;
  }
  const strong = /\blandelijk\b|\bmeerderen\b|\bheel nederland\b|\bnationaal\b/i.test(hay) || hits>=3;
  return {yes: hits>0, strong, why: hits+' keyword hit(s)'};
}

/* ---------------- v12.3 Mijn Odido portal health (community-driven) ----------------
   Server-side mirror of the dashboard detector: mijn.odido.nl / the Odido app have
   no public status page, so the Action derives portal incidents from community
   activity. moFlags() tags every topic with {hit, outage, login}; the fetcher
   aggregates distinct recent topics into levels (0 quiet / 1 isolated / 2 elevated
   / 3 likely outage) and logs start/clear events into data/events.jsonl. STRONG
   outage wording always marks a portal outage; WEAK generic wording ("werkt niet")
   defers to login terms so password-reset topics do not inflate the outage count.
   All regexes are linear-bounded (ReDoS safe). */
const MO_CONTEXT_RE = /\bmijn\s*odido\b|\bmijnodido\b|\bmy\s+odido\b|\bodido\s*(?:app|portaal|portal|website|inlog(?:pagina)?)\b/i;
const MO_OUTAGE_STRONG_RES = [
  /\bstoring(?:en|s)?\b/i, /\buitgevallen?\b/i, /\b(?:helemaal\s+)?down\b/i,
  /\bplat(?:t|te)?\b/i, /\blaad[t]?\s+(?:niet|meer)\b/i, /\bonbereikbaar\b/i,
  /\bniet\s+(?:bereikbaar|beschikbaar)\b/i, /\bonderhoud\b/i,
  /\bcrash(?:t|en|es|te)?\b/i, /\bwit\s+(?:scherm|screen)\b/i,
  /\bgeen\s+toegang\s+(?:tot\s+)?(?:de\s+|het\s+)?(?:portal|website|app|omgeving)\b/i,
  /\bligt\s+(?:eruit|plat)\b/i, /\bkapot\b/i, /\btimeouts?\b/i,
];
const MO_OUTAGE_WEAK_RES = [
  /\bwerkt\s+niet\b/i, /\bdoe[tn]\s+het\s+niet\b/i,
  /\bfout(?:code)?\b/i, /\berror\s?5\d\d\b/i,
];
const MO_LOGIN_RES = [
  /\binlog(?:gen|t|de)?\b/i, /\bkan\s+niet\s+(?:meer\s+)?(?:in|uit)loggen/i,
  /\blogin\s+(?:fail|proble|error|issue|werkt|page)/i, /\bwachtwoord\b/i,
  /\bverificatie(?:code|mail)?\b/i, /\binlogcode\b/i, /\bgeblokkeerd\b/i,
  /\bbuitengesloten\b/i,
  /\baccount\s+(?:geblokkeerd|kwijt|opheffen|verwijderen|aanmaken|aangemaakt|werkt)\b/i,
  /\b2[\s-]?fa\b/i, /\btotp\b/i, /\bsms[\s-]?code\b/i, /\bauthenticat/i,
  /\b(?:resett?|herstel|verander|wijzig)\w*\s+(?:mijn\s+)?wachtwoord/i,
  /\b(?:lost|forgot)\s+(?:my\s+)?password\b/i, /\buit(?:ge)?gelogd\b/i,
  /\bgeen\s+toegang\s+(?:tot\s+)?(?:mijn\s+)?(?:account|profiel|gegevens)\b/i,
  /\binlog\s+(?:scherm|pagina)\s+(?:werkt|laadt|vast)/i,
];
function moFlags(hay) {
  if (!hay || !MO_CONTEXT_RE.test(hay)) return null;
  const login = MO_LOGIN_RES.some((re)=>re.test(hay));
  const strongOut = MO_OUTAGE_STRONG_RES.some((re)=>re.test(hay));
  const outage = strongOut || (!login && MO_OUTAGE_WEAK_RES.some((re)=>re.test(hay)));
  return outage || login ? {hit: true, outage, login} : null;
}
/* level thresholds [elevated, likely]: outage 2/24h or 2/6h -> elevated,
   3/24h or 2/6h -> likely; login 3/24h or 2/6h -> elevated, 4/24h or 3/6h ->
   likely (login one topic stricter: single-user password trouble is routine).
   A single recent topic is always level 1 (isolated - never alerts). */
const MO_THRESHOLDS = {outage: {n24: [2, 3], n6: [2, 2]}, login: {n24: [3, 4], n6: [2, 3]}};
const MO_WINDOW = {d24: 24*3600e3, d6: 6*3600e3};
function moLevel(kind, n, n6) {
  const t = MO_THRESHOLDS[kind];
  if (n>=t.n24[1] || n6>=t.n6[1]) return 3;
  if (n>=t.n24[0] || n6>=t.n6[0]) return 2;
  return n>=1 ? 1 : 0;
}
/* aggregate {login:{level,n,...}, outage:{...}} over the current topic store */
function mijnOdidoSignal(topics) {
  const now = Date.now();
  const sig = {login: {n: 0, n6: 0, solved: 0}, outage: {n: 0, n6: 0, solved: 0}, union: 0};
  const seen = new Set();
  for (const t of topics) {
    if (!t.mo || (t.lastAct||0) < now-MO_WINDOW.d24) continue;
    seen.add(t.id);
    for (const kind of ['login', 'outage']) {
      if (!t.mo[kind]) continue;
      const s = sig[kind];
      s.n++;
      if (t.solved||t.solution) s.solved++;
      if ((t.lastAct||0) > now-MO_WINDOW.d6) s.n6++;
    }
  }
  sig.login.level = moLevel('login', sig.login.n, sig.login.n6);
  sig.outage.level = moLevel('outage', sig.outage.n, sig.outage.n6);
  sig.max = Math.max(sig.login.level, sig.outage.level);
  sig.union = seen.size;
  return sig;
}

/* ---------------- Dutch region detection ---------------- */
const PROVN = {NH: 'Noord-Holland', ZH: 'Zuid-Holland', UT: 'Utrecht', NB: 'Noord-Brabant', LI: 'Limburg',
  GE: 'Gelderland', OV: 'Overijssel', DR: 'Drenthe', GR: 'Groningen', FR: 'Friesland', FL: 'Flevoland', ZE: 'Zeeland'};
const NL_CITIES_SRC =
  'Amsterdam:NH|Rotterdam:ZH|Den Haag:ZH|DenHaag:ZH|\'s-Gravenhage:ZH|Utrecht:UT|Eindhoven:NB|Groningen:GR|Tilburg:NB|'+
  // PingScope probe locations first (before shorter look-alike names, e.g. Alphen:NB):
  // the probe-city matcher walks this list in order, so multi-word municipalities that
  // contain a shorter city name must precede it ("Alphen aan den Rijn" > "Alphen")
  'Alphen aan den Rijn:ZH|Alphen aan Den Rijn:ZH|Hattem:GE|Weesp:NH|Ouwerkerk:ZE|Hilversum Noord:NH|'+
  'Almere:FL|Breda:NB|Nijmegen:GE|Apeldoorn:GE|Haarlem:NH|Arnhem:GE|Enschede:OV|Amersfoort:UT|Zaanstad:NH|Zaandam:NH|'+
  '\'s-Hertogenbosch:NB|Den Bosch:NB|Zwolle:OV|Leiden:ZH|Maastricht:LI|Dordrecht:ZH|Ede:GE|Leeuwarden:FR|Alkmaar:NH|'+
  'Emmen:DR|Delft:ZH|Venlo:LI|Deventer:OV|Sittard:LI|Geleen:LI|Helmond:NB|Heerlen:LI|Hilversum:NH|Oss:NB|Amstelveen:NH|'+
  'Purmerend:NH|Roosendaal:NB|Schiedam:ZH|Spijkenisse:ZH|Veenendaal:UT|Almelo:OV|Gouda:ZH|Hoorn:NH|Lelystad:FL|'+
  'Nieuwegein:UT|Uden:NB|Woerden:UT|Waalwijk:NB|Barneveld:GE|Sneek:FR|Drachten:FR|Hoogeveen:DR|Meppel:DR|Kampen:OV|'+
  'Boxtel:NB|Waalre:NB|Veldhoven:NB|Son:NB|Bergen op Zoom:NB|Stein:LI|Beek:LI|'+
  'Weert:NB|Epe:GE|Harderwijk:GE|Zeewolde:FL|Dronten:FL|Huizen:NH|Bussum:NH|Naarden:NH|Hillegom:ZH|Noordwijk:ZH|'+
  'Noordwijkerhout:ZH|Katwijk:ZH|Oegstgeest:ZH|Leiderdorp:ZH|Zoetermeer:ZH|Delfgauw:ZH|Pijnacker:ZH|Nootdorp:ZH|'+
  'Ypenburg:ZH|Leidschendam:ZH|Voorburg:ZH|Rijswijk:ZH|Capelle aan den IJssel:ZH|Krimpen aan den IJssel:ZH|'+
  'Vlaardingen:ZH|Maassluis:ZH|Barendrecht:ZH|Zwijndrecht:ZH|Papendrecht:ZH|Hendrik-Ido-Ambacht:ZH|Alblasserdam:ZH|'+
  'Sliedrecht:ZH|Gorinchem:ZH|Zaltbommel:GE|Tiel:GE|Wageningen:GE|Rhenen:GE|Wijk bij Duurstede:UT|'+
  'Culemborg:GE|Houten:UT|IJsselstein:UT|Montfoort:UT|Oudewater:UT|Schoonhoven:ZH|Bodegraven:ZH|Bodegraven-Reeuwijk:ZH|'+
  'Reeuwijk:ZH|Haastrecht:ZH|Ouderkerk aan den IJssel:ZH|Nieuwerkerk aan den IJssel:ZH|Moordrecht:ZH|'+
  'Waddinxveen:ZH|Berkel en Rodenrijs:ZH|Bleiswijk:ZH|Bergschenhoek:ZH|Lansingerland:ZH|'+
  'Den Helder:NH|Castricum:NH|Heiloo:NH|Uitgeest:NH|Wormerveer:NH|Oostzaan:NH|Krommenie:NH|'+
  'Assendelft:NH|Heerhugowaard:NH|Langedijk:NH|Noord-Scharwoude:NH|Obdam:NH|Wieringerwerf:NH|Enkhuizen:NH|'+
  'Edam:NH|Volendam:NH|Monnickendam:NH|Ilpendam:NH|Landsmeer:NH|Zunderdorp:NH|Ransdorp:NH|Durgerdam:NH|'+
  'Uithoorn:NH|De Kwakel:NH|Mijdrecht:UT|Vinkeveen:UT|Wilnis:UT|Kockengen:UT|Haarzuilens:UT|Vleuten:UT|De Meern:UT|'+
  'Zeist:UT|Driebergen:UT|Doorn:UT|Driebergen-Rijsenburg:UT|Bunnik:UT|Odijk:UT|Werkhoven:UT|'+
  'Zetten:GE|Ochten:GE|Driel:GE|Elst:GE|Duiven:GE|Westervoort:GE|Velp:GE|Rozendaal:GE|'+
  'Oosterbeek:GE|Renkum:GE|Heelsum:GE|Doorwerth:GE|Lunteren:GE|Bennekom:GE|Hoenderloo:GE|Uddel:GE|Stroe:GE|'+
  'Wezep:GE|Oldebroek:GE|Nunspeet:GE|Elburg:GE|Vaassen:GE|Emst:GE|Twello:GE|Voorst:GE|Zutphen:GE|Warnsveld:GE|'+
  'Eefde:GE|Gorssel:GE|Lochem:GE|Barchem:GE|Almen:GE|Harfsen:GE|Vorden:GE|Bronckhorst:GE|Steenderen:GE|'+
  'Baak:GE|Giesbeek:GE|Groesbeek:GE|Berg en Dal:GE|Mook:GE|Plasmolen:GE|Heumen:GE|Malden:GE|Overasselt:GE|'+
  'Wijchen:GE|Bemmel:GE|Huissen:GE|Lent:GE|Andelst:GE|Valburg:GE|Slijk-Ewijk:GE|Oosterhout:GE|'+
  'Wijhe:OV|Raalte:OV|Heeten:OV|Luttenberg:OV|Witharen:OV|Ommen:OV|Den Ham:OV|Vroomshoop:OV|Dalfsen:OV|Oudleusen:OV|'+
  'Gramsbergen:OV|Hardenberg:OV|Westerhaar:OV|Vriezenveen:OV|Borne:OV|Beckum:OV|'+
  'Losser:OV|Oldenzaal:OV|Ootmarsum:OV|Tubbergen:OV|Denekamp:OV|Wierden:OV|Rijssen:OV|Holten:OV|Markelo:OV|'+
  'Diepenheim:OV|Goor:OV|Haaksbergen:OV|Boekelo:OV|Coevorden:DR|Schoonebeek:DR|'+
  'Nieuw Amsterdam:DR|Zuidlaren:DR|Assen:DR|Beilen:DR|Westerbork:DR|Orvelte:DR|Borger:DR|Bargerveen:DR|'+
  'Veendam:GR|Hoogezand:GR|Sappemeer:GR|Winschoten:GR|Oldambt:GR|Scheemda:GR|Ter Apel:GR|Stadskanaal:GR|'+
  'Pekela:GR|Oude Pekela:GR|Nieuwe Pekela:GR|Appingedam:GR|Delfzijl:GR|Loppersum:GR|Bedum:GR|Ten Boer:GR|'+
  'Haren:GR|Glimmen:GR|Zuidhorn:GR|Grijpskerk:GR|Leek:GR|Marum:GR|Uithuizen:GR|Uithuizermeeden:GR|Roodeschool:GR|'+
  'Eelde:DR|Paterswolde:DR|Vries:DR|Norg:DR|'+
  'Heerenveen:FR|Joure:FR|IJlst:FR|Bolsward:FR|Workum:FR|Hindeloopen:FR|Stavoren:FR|'+
  'Sloten:FR|Lemmer:FR|Oudemirdum:FR|Balk:FR|Wijckel:FR|Rijs:FR|Koudum:FR|Molkwerum:FR|Scharnegoutum:FR|'+
  'Oppenhuizen:FR|Uterterp:FR|Terherne:FR|Akkrum:FR|Grou:FR|Warten:FR|Reduzum:FR|Eagum:FR|'+
  'Stiens:FR|Hallum:FR|Ferwert:FR|Blije:FR|Holwerd:FR|Ternaard:FR|'+
  'Dongjum:FR|Sexbierum:FR|Wynalden:FR|W\u00fbnseradiel:FR|Makkum:FR|Heeg:FR|Blauwhuis:FR|'+
  'Midsland:FR|Terschelling:FR|West-Terschelling:FR|Oosterend:FR|Lies:FR|Formerum:FR|'+
  'Vlieland:FR|Oost-Vlieland:FR|Urk:FL|Emmeloord:FL|Biddinghuizen:FL|Swifterbant:FL|'+
  'Noordoostpolder:FL|Ens:FL|Vollenhove:FL|Blokzijl:FL|Kuinre:FL|'+
  'Middelburg:ZE|Vlissingen:ZE|Terneuzen:ZE|Hulst:ZE|Sluis:ZE|Aardenburg:ZE|Oostburg:ZE|'+
  'Zierikzee:ZE|Renesse:ZE|Burgh-Haamstede:ZE|Westkapelle:ZE|Domburg:ZE|Oostkapelle:ZE|Vrouwenpolder:ZE|'+
  'Yerseke:ZE|Kruiningen:ZE|Kapelle:ZE|Wemeldinge:ZE|Arnemuiden:ZE|Veere:ZE|'+
  'Valkenswaard:NB|Bergeijk:NB|Reusel:NB|Bladel:NB|Eersel:NB|Duizel:NB|Knegsel:NB|Wintelre:NB|Bergeyk:NB|'+
  'Goirle:NB|Hilvarenbeek:NB|Alphen:NB|Chaam:NB|Gilze:NB|Rijen:NB|Dongen:NB|'+
  'Loon op Zand:NB|Kaatsheuvel:NB|De Moer:NB|Vught:NB|Esch:NB|Haaren:NB|Oisterwijk:NB|Berkel-Enschot:NB|'+
  'St. Willebrord:NB|Willebrordus:NB|Esschen:NB|Sprundel:NB|Zegge:NB|Rucphen:NB|'+
  'Achtmaal:NB|Klein-Zundert:NB|Rijsbergen:NB|Prinsenbeek:NB|Bavel:NB|Ulvenhout:NB|Galder:NB|Zoeterwoude:ZH|'+
  'Oud Ade:ZH|Kaag:ZH|Leimuiden:ZH|Hoogmade:ZH|Woubrugge:ZH|Ter Aar:ZH|Nieuwkoop:ZH|Kortenhoef:NH|'+
  '\'s-Graveland:NH|Ankeveen:NH|Nederhorst den Berg:NH|Loenen aan de Vecht:NH|Breukelen:UT|Nieuwersluis:UT|'+
  'Loosdrecht:NH|Laren:NH|Blaricum:NH|Eemnes:UT|Baarn:UT|Soest:UT|'+
  'Leusden:UT|Achterveld:UT|Stoutenburg:UT|Schokland:FL|Kraggenburg:FL|Marknesse:FL|'+
  'Rutten:FL|Nagele:FL|Espel:FL|Bant:FL|Creil:FL|Tollebeek:FL|Kadoelen:FL|'+
  'Bergen aan Zee:NH|Schoorl:NH|Groet:NH|Bakkum:NH|Egmond aan Zee:NH|Egmond-Binnen:NH|'+
  'Egmond aan den Hoef:NH|Aagtdorp:NH|Beverwijk:NH|Wijk aan Zee:NH|Heemskerk:NH|Velsen:NH|IJmuiden:NH|'+
  'Santpoort:NH|Driehuis:NH|Velserbroek:NH|Bloemendaal:NH|Overveen:NH|Aerdenhout:NH|Zandvoort:NH|'+
  'Heemstede:NH|Bennebroek:NH|Vogelenzang:NH|Bloemendaal aan Zee:NH|Spaarndam:NH|Halfweg:NH|Zwanenburg:NH|'+
  'Lijnden:NH|Badhoevedorp:NH|Schiphol:NH|Rijsenhout:NH|Lisserbroek:NH|Aalsmeer:NH|Kudelstaart:NH|'+
  'Oude Meer:NH|Sloten:NH|Nieuw-Vennep:NH|Rozenburg:NH|Blokker:NH|'+
  'Zwaag:NH|Wognum:NH|Nieuwe Niedorp:NH|Oude Niedorp:NH|Lutjebroek:NH|Grootebroek:NH|Bovenkarspel:NH|'+
  'Stede Broec:NH|Andijk:NH|Medemblik:NH|Opperdoes:NH|Twisk:NH|Midwoud:NH|Nibbixwoud:NH|Wijzend:NH|'+
  'Hauwert:NH|Westwoud:NH|Venhuizen:NH|Drechterland:NH|Westzaan:NH|Koog aan de Zaan:NH|'+
  'Zaandijk:NH|Graft:NH|De Rijp:NH|Middenbeemster:NH|Noordbeemster:NH|Beemster:NH|Jisp:NH|Oosthuizen:NH|'+
  'Warder:NH|Zeevang:NH|Beets:NH|Scharwoude:NH|Klaaswaal:NH|Numansdorp:NH|Cillaarshoek:NH|'+
  'Mijnsheerenland:NH|Westmaas:NH|Brandwijk:NH|Heinenoord:NH|Goidschalxoord:NH|Puttershoek:NH|Maasdam:NH|'+
  'Westeinde:NH|Zuid-Beijerland:NH|Nieuw-Beijerland:NH|Oud-Beijerland:NH|Zuidhoorn:NH|Greup:NH|Goudswaard:NH|'+
  'Piershil:NH|Korendijk:NH|Goedereede:NH|Ouddorp:NH|Stellendam:NH|Scheffersdijk:NH|Melissant:NH|Dirksland:NH|'+
  'Herkingen:NH|Nieuwe-Tonge:NH|Sommelsdijk:NH|Rockanje:NH|Oostvoorne:NH|Tinte:NH|Vierpolders:NH|'+
  'Brielle:NH|Voorne aan Zee:NH|Hellevoetsluis:NH|Nieuw-Helvoet:NH|Nieuwenhoorn:NH|'+
  'Den Hoorn:ZH|De Lier:ZH|Terbregge:ZH|Wetsinge:GR|Sauwerd:GR|'+
  'Winsum:GR|Obergum:GR|Warffum:GR|Usquert:GR|Kantens:GR|Rottum:GR|Baflo:GR|Mensingeweer:GR|Leens:GR|'+
  'Zoutkamp:GR|Niehove:GR|Ezinge:GR|Aduard:GR|Saaksum:GR|Oldehove:GR|Feerwerd:GR|Garnwerd:GR|Oostum:GR|'+
  'Noorddijk:GR|Oosterwolde:GR|Garmerwolde:GR|Thesinge:GR|Kloosterburen:GR|Zuurdijk:GR|'+
  'Onnen:GR|Annen:GR|Eext:GR|Aa en Hunze:GR|Rolde:GR|Balloo:GR|Eexterveen:GR|Gasselte:GR|Drouwen:GR|'+
  'Bronneger:GR|Buinen:GR|Ees:GR|Eexterzande:GR|Klijndijk:GR|'+
  'Anreep:GR|Schoonlo:GR|Hune:GR|Dwingeloo:DR|Spier:DR|Wijster:DR|Balinge:DR|'+
  'Smilde:DR|Bovensmilde:DR|Witteveen:DR|Hoogersmilde:DR|Diever:DR|Uffelte:DR|Havelte:DR|'+
  'Darp:DR|Oude Willem:DR|Frederiksoord:DR|Wilhelminaoord:DR|Makkinga:DR|Donkerbroek:DR|'+
  'Fochteloo:DR|Ravenswoud:DR|Tsjalleberd:FR|Terheijden:NB|Made:NB|Drimmelen:NB|Geertruidenberg:NB|'+
  'Lage Zwaluwe:NB|Hooge Zwaluwe:NB|Langeweg:NB|Moerdijk:NB|Zevenbergen:NB|Zevenbergschen Hoek:NB|Klundert:NB|'+
  'Fijnaart:NB|Heijningen:NB|Stampersgate:NB|Willemstad:NB|Nieuw-Vossemeer:NB|Halsteren:NB|'+
  'Wouw:NB|Heerle:NB|Moerstraten:NB|Kortgene:ZE|Kamperland:ZE|Wisings:ZE|Wissekerke:ZE|'+
  'Kats:ZE|Rilland:ZE|Krabbendijke:ZE|Waarde:ZE|Hansweert:ZE|Oudelande:ZE|Graauw:ZE|Kloosterzande:ZE|'+
  'Hengstdijk:ZE|Walsoorden:ZE|Heinkenszand:ZE|Biggekerke:ZE|Koudekerke:ZE|Serooskerke:ZE|'+
  'Gapinge:ZE|Aagtekerke:ZE|Meliskerke:ZE|Kleverskerke:ZE|Zoutelande:ZE|'+
  'Oud-Sabbinge:ZE|Wolphaartsdijk:ZE|Baarland:ZE|Borssele:ZE|'+
  'Eede:ZE|Retranchement:ZE|Sint Kruis:ZE|Zuidzande:ZE|Cadzand:ZE|Nieuwvliet:ZE|'+
  'Hoofdplaat:ZE|Biervliet:ZE|Waterlandkerkje:ZE|Schoondijke:ZE|Breskens:ZE|Groede:ZE|'+
  'IJzendijke:ZE|Driewegen:ZE|Philippine:ZE|Terhole:ZE|Ossenisse:ZE|Lamswaarde:ZE|'+
  'Zaamslag:ZE|Axel:ZE|Zuiddorpe:ZE|Koewacht:ZE|Spui:ZH|Westdorpe:ZE|Sas van Gent:ZE|Sluiskil:ZE|'+
  'Borsele:ZE|Levern:ZE|\'s-Heerenhoek:ZE|Ovezande:ZE|Gors:ZE|Hoedekenskerke:ZE|'+
  'Lewedorp:ZE|Nieuwdorp:ZE|Slinge:ZE|Hanstede:ZE|Eversdijk:ZE|Bemmels:ZE';
const NL_CITIES = (()=>{ // deduped once, first occurrence wins
  const seen = new Set(); const out = [];
  for (const s of NL_CITIES_SRC.split('|')) {
    const [n, p] = s.split(':');
    const name=(n||'').trim(); const prov=PROVN[p]||'';
    if (name.length<3 || !prov) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key); out.push({n: name, prov});
  }
  return out;
})();
const NL_CITY_RE = new RegExp(
    '\\b(' + NL_CITIES.map((c)=>c.n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'gi');
const NL_CITY_SET = new Set(NL_CITIES.map((c)=>c.n.toLowerCase()));
const NL_PROV_RE = new RegExp(
    '\\b(' + Object.values(PROVN).join('|') + ')\\b', 'gi');
const ZIP_RE = /\b([1-9]\d{3})\s?([A-Za-z]{2})\b/g;
const ZIP_NOISE = /^(mb|gb|kb|ms|km|pp|nl)$/i; // letter pairs that are usually units, never postcode letters
// bare digits after the WORD "postcode" ("geen internet in postcode 5835") - a
// 4-digit postcode AREA without the letter suffix. Resolvable to place level by
// PDOK/Nominatim, and reliable because the word "postcode" anchors it.
const ZIP_PREFIX_RE = /\bpostcode\s+([1-9]\d{3})\b/gi;

function extractZips(txt) {
  const out = [];
  let m; ZIP_RE.lastIndex = 0;
  while ((m = ZIP_RE.exec(txt))) {
    const zip = m[1] + ' ' + m[2].toUpperCase();
    if (!ZIP_NOISE.test(m[2])) out.push(zip);
  }
  // "postcode 5835" -> area-level signal; skip if a full 5835 XX zip was already found
  ZIP_PREFIX_RE.lastIndex = 0;
  while ((m = ZIP_PREFIX_RE.exec(txt))) {
    if (!out.some((z)=>z.startsWith(m[1]+' '))) out.push(m[1]);
  }
  return [...new Set(out)];
}
function extractCities(txt) {
  const out = [];
  let m; NL_CITY_RE.lastIndex = 0;
  while ((m = NL_CITY_RE.exec(txt))) {
    const matched = m[1];
    const c = NL_CITIES.find((x)=>x.n.toLowerCase()===matched.toLowerCase());
    if (!c) continue;
    // proper-noun heuristic: short place names must be capitalized in the text
    // (avoids English/Dutch common words like "best", "goes", "houten" lower-case)
    if (matched.length<=6 && matched[0]!==matched[0].toUpperCase()) continue;
    if (out.some((o)=>o.name===c.n)) continue;
    out.push({name: c.n, prov: c.prov, via: 'list'});
  }
  return out;
}
function extractProvinces(txt) {
  const out = [];
  let m; NL_PROV_RE.lastIndex = 0;
  while ((m = NL_PROV_RE.exec(txt))) out.push({name: m[1], prov: m[1], via: 'list'});
  return out;
}

/* Dutch street names with optional house number ("Kapitein Hatterasstraat 12", "Lindelaan, Rotterdam")
   - used to place a thread in a region even when no zipcode is given. Capitalized words ending
   in a street-type suffix. Validated later by geocoding: unresolvable streets simply never group. */
const STREET_SUFFIX = '(?:straat|laan|weg|plein|kade|gracht|dijk|singel|steeg|pad|plantsoen|baan|wal|dreef|boulevard|hof|markt|hofje|gaarde|marke|stede|brink)';
const STREET_RE = new RegExp(
    '\\b((?:[A-Z][a-zA-Z\u00e9\u00eb\u00ef\u00f6\u00fc\u00e1\u00e0\'\u2019\\-]{1,20}\\s){0,2}[A-Z][a-zA-Z\u00e9\u00eb\u00ef\u00f6\u00fc\u00e1\u00e0\'\u2019\\-]{1,20}?' + STREET_SUFFIX + ')\\b' +
  '(\\s+\\d{1,4}(?:\\s?[a-zA-Z](?![a-zA-Z]))?)?', 'g');
function extractStreets(txt) {
  const out = [];
  let m; STREET_RE.lastIndex = 0;
  while ((m = STREET_RE.exec(txt))) {
    const name = m[1].replace(/\s+/g, ' ').trim();
    const num = (m[2]||'').trim();
    if (name.length<7) continue; // too short to be a real street name
    if (NL_CITY_SET.has(name.toLowerCase())) continue; // "Amsterdam" ends in "dam" - not a street
    const label = name + (num ? ' '+num : '');
    if (!out.some((o)=>o.label===label)) out.push({label, name, num});
    if (out.length>=6) break;
  }
  return out;
}

function clamp(t, n) {
  t=String(t||'').trim(); return t.length>n ? t.slice(0, n-1).replace(/\s+\S*$/, '')+'…' : t;
}
const isStaffWord = (s) => /moderator|webcare|odido|t-?mobile|admin|staff|community team/i.test(String(s||''));

/* OWASP: every URL that came from a scraped page is rendered only when it
   points at an allowlisted https host - blocks javascript:/data: injections
   that could ride along through a compromised proxy response. */
const SAFE_URL_RE = /^https:\/\/(community\.odido\.nl|www\.odido\.nl|odido\.nl|allestoringen\.nl|www\.allestoringen\.nl|downdetector\.nl|www\.downdetector\.nl|smokeping-nl1\.servperso\.net|smokeping-de1\.servperso\.net|smokeping\.hostio\.solutions|stat\.ripe\.net|web\.stedin\.net|www\.stedin\.net|stedin\.net|www\.liander\.nl|liander\.nl|www\.enexis\.nl|enexis\.nl|coteqnetbeheer\.nl|www\.rendonetwerken\.nl|rendonetwerken\.nl|westlandinfra\.nl|kpn\.com|www\.kpn\.com|glaspoort\.nl|www\.glaspoort\.nl|gasenstroomstoringen\.nl|www\.gasenstroomstoringen\.nl|eneco\.nl|www\.eneco\.nl|essent\.nl|www\.essent\.nl|vattenfall\.nl|www\.vattenfall\.nl|greenchoice\.nl|www\.greenchoice\.nl|freedom\.nl|www\.freedom\.nl|on-nl\.com|www\.on-nl\.com|online\.nl|www\.online\.nl)\//;
function safeUrl(u) {
  u = String(u||''); return SAFE_URL_RE.test(u) ? u : '#';
}

const POST_DATE_RE = /^\s*([a-z]{2,})\.?\s+(\d{1,2}),?\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*([ap])\.?\s?m\.?\s*(utc)?\s*$/i;
const POST_MON = {jan: 0, feb: 1, mar: 2, apr: 3, may: 4, mei: 4, jun: 5, jul: 6, aug: 7, sep: 8,
  oct: 9, okt: 9, nov: 10, dec: 11, maa: 2, mrt: 2};
function postDateMs(s) {
  const m = POST_DATE_RE.exec(String(s||''));
  if (!m) return null;
  const mon = POST_MON[m[1].slice(0, 3).toLowerCase()];
  if (mon===undefined) return null;
  let h = (+m[4])%12; if (/p/i.test(m[6])) h += 12;
  return Date.UTC(+m[3], mon, +m[2], h, +m[5]);
}

const NL_MON = {januari: 0, februari: 1, maart: 2, april: 3, mei: 4, juni: 5, juli: 6,
  augustus: 7, september: 8, oktober: 9, november: 10, december: 11};
function parseOfficialUpdates(txt) {
  let body = htmlToText(txt);
  body = body.replace(/\s+/g, ' ');
  const HEAD_TAIL = '(?=\\s*We zetten|\\s*Er is|\\s*Versie\\s|\\s*Deze update|\\s*We voeren|\\s*Vanaf|\\s*Vandaag|\\s*\\.\\s|\\s*$)';
  const re = new RegExp(
      '(\\d{1,2})\\s+(januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december)\\s+(\\d{4})\\s*[-\u2013\u2014]?\\s*' +
    '(nieuwe\\s+versie\\s+|update\\s+|software-?update\\s+|firmware-?update\\s+|nieuwe\\s+firmware\\s+)' +
    '(.{3,120}?)'+HEAD_TAIL, 'gi');
  const heads = [];
  let m; re.lastIndex = 0;
  while ((m = re.exec(body))) {
    const day = +m[1]; const mon = NL_MON[m[2].toLowerCase()]; const yr = +m[3];
    if (mon===undefined || isNaN(day)) continue;
    heads.push({date: Date.UTC(yr, mon, day),
      dev: m[5].trim().replace(/[.\s]+$/, '').replace(/\s+(We zetten|Er is een|Versie|Deze update|We voeren).*$/i, ''),
      start: m.index + m[0].length, headIndex: m.index, end: -1});
    if (heads.length>=15) break;
  }
  for (let i=0; i<heads.length; i++) {
    // segment = text from this entry's heading to the NEXT heading (no version bleed)
    heads[i].end = heads[i+1] ? heads[i+1].headIndex : Math.min(heads[i].start+900, body.length);
  }
  return heads.map((h)=>{
    const seg = body.slice(h.start, h.end);
    return {date: h.date, title: 'nieuwe versie '+h.dev, device: h.dev,
      vers: extractVersions(seg).slice(0, 6), sum: clamp(seg, 240)};
  });
}
// map an official entry + one version string to a firmware-store model
function modelForVersion(e, v) {
  const d = ((e.device||'')+' '+(e.title||'')).toLowerCase();
  const vs = String(v);
  if (/mediabox/.test(d)) return /^2\.\d/.test(vs) ? 'Mediabox TV menu' : 'Mediabox';
  if (/android\s+tv/.test(d)) return 'Android TV app';
  if (/fire\s?os/.test(d)) return 'FireOS TV app';
  if (/samsung|lg\b|smart\s?tv/.test(d)) return 'Smart TV app';
  if (/online\s+tv|tv\.odido/.test(d)) return 'Odido Online TV app';
  return null;
}

function findDeepKey(obj, key) {
  if (!obj || typeof obj!=='object') return null;
  if (Array.isArray(obj[key])) return obj[key];
  for (const k of Object.keys(obj)) {
    const r = findDeepKey(obj[k], key);
    if (r) return r;
  }
  return null;
}
// extract the plain text after a section heading ("Most reported locations" etc.)
function extSection(txt, headings) {
  const plain = String(txt)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, '\n');
  const lines = plain.split('\n').map((l)=>l.trim()).filter(Boolean);
  let start = -1;
  for (const hl of headings) {
    const i = lines.findIndex((l)=>l.toLowerCase().includes(hl));
    if (i>=0 && (start<0 || i<start)) start = i;
  }
  if (start<0) return '';
  return lines.slice(start+1, start+16).join(' \u00b7 ').slice(0, 800);
}
function parseExternal(txt) {
  const head = txt.slice(0, 6000);
  if (/__cf_chl|cf-challenge|Just a moment|One moment, please|challenge-platform/i.test(head)) {
    return {state: 'challenge', note: 'bot-check on their side (they block proxy IPs)'};
  }
  // regional data: cities named under "Most reported locations" + problem mix percentages
  const locSec = extSection(txt, ['most reported locations', 'meest gemelde locaties']);
  const cities = locSec ? extractCities(locSec).map((c)=>c.name) : [];
  const probSec = extSection(txt, ['most reported problems', 'meest gemelde problemen']);
  const pctProblems = [];
  const PRE = /(\d{1,2})\s?%\s*(mobile internet|broadband internet|total blackout|mobile phone|landline internet|tv|wifi|no signal|dialing|reception|geen internet|vast internet)/gi;
  let pm; PRE.lastIndex = 0;
  while ((pm = PRE.exec(probSec||''))) pctProblems.push({pct: +pm[1], label: pm[2]});
  let problems = null;
  const m = txt.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (m) {
    try {
      const j = JSON.parse(m[1]);
      problems = findDeepKey(j, 'problems') || findDeepKey(j, 'outages') || null;
    } catch (e) {}
  }
  if (problems && problems.length) {
    const now = Date.now();
    const recent = problems.filter((p)=>{
      const d = Date.parse(p.date || p.startTime || p.created || '');
      return !isNaN(d) && now-d < 24*3600e3;
    });
    const base = recent.length ? {state: 'issues', note: recent.length+' problem(s) in the last 24 h reported there'} : {state: 'clear', note: 'no outages in the last 24 h'};
    base.reports = problems.length; base.cities = cities; base.problems = pctProblems;
    if (cities.length) base.note += ' \u00b7 hot regions: '+cities.slice(0, 6).join(', ');
    return base;
  }
  // status line (Downdetector wording + Dutch equivalents)
  if (/user reports show no current problems/i.test(txt) || /geen storingen|geen problemen|geen uitval/i.test(txt)) {
    const note = 'site reports no outages right now' + (cities.length ? ' \u00b7 hot regions (24 h): '+cities.slice(0, 6).join(', ') : '') +
      (pctProblems.length ? ' \u00b7 '+pctProblems.map((p)=>p.pct+'% '+p.label).join(', ') : '');
    return {state: 'clear', note, cities, problems: pctProblems};
  }
  if (/user reports indicate possible problems/i.test(txt)) {
    return {state: 'possible', note: 'site reports possible problems' + (cities.length ? ' \u00b7 hot regions: '+cities.slice(0, 6).join(', ') : ''), cities, problems: pctProblems};
  }
  if (/storing|outage|problem/i.test(txt)) {
    const note = 'page loaded - check the source directly for detail' + (cities.length ? ' \u00b7 hot regions: '+cities.slice(0, 6).join(', ') : '');
    return {state: 'data', note, cities, problems: pctProblems, reports: null};
  }
  return {state: 'unknown', note: 'page content not recognized', cities: [], problems: []};
}

function normZip(z) {
  const m = String(z||'').toUpperCase().replace(/\s+/g, '').match(/^([1-9]\d{3})([A-Z]{2})$/);
  return m ? m[1]+' '+m[2] : '';
}
const ZIP_PLAIN_RE = /\b[1-9]\d{3}\s?[A-Za-z]{2}\b/g; // non-capturing variant for raw scans
function titleCaseNL(s) {
  return String(s||'').toLowerCase().replace(/(^|[\s'-])([a-z\u00e0-\u00fe])/g, (m, a, b)=>a+b.toUpperCase());
}

function gridRecord(op, o) {
  const rec = {id: String(o.id), op: op.id, kind: o.kind==='maintenance' ? 'maintenance' : 'outage',
    energy: o.energy||'Elektriciteit', place: String(o.place||'').trim(),
    zips: [...new Set((o.zips||[]).map(normZip).filter(Boolean))].slice(0, 24),
    streets: [...new Set((o.streets||[]).map((s)=>String(s).trim()).filter(Boolean))].slice(0, 8),
    status: String(o.status||''), timeTxt: String(o.timeTxt||''), when: o.when||Date.now()};
  GEO_COLLECT.push(...rec.zips); // geocode the outage's own zips (PDOK direct, budgeted)
  return rec;
}

/* --- per-operator parsers --- */
function lianderPlaces(txt) {
  const j = JSON.parse(txt);
  if (!j || !Array.isArray(j.locations)) throw new Error('unexpected Liander payload');
  return j.locations.map((l)=>({name: String(l.locationName||'').trim(), n: +l.amountOfOutages||1})).filter((p)=>p.name);
}
function lianderOutages(op, txt, place) {
  const j = JSON.parse(txt);
  const arr = (j && j.outages) || [];
  return arr.map((x)=>gridRecord(op, {id: String(x.outageNumber||x.reportTime+'|'+place),
    kind: /gepland/i.test(String(x.cause||'')) ? 'maintenance' : 'outage',
    energy: String(x.energyType||'Elektriciteit'), place: String(x.affectedPlaces||place||'').trim(),
    zips: String(x.affectedPostalCodes||'').split(';'),
    streets: String(x.affectedStreets||'').split(';'),
    status: String(x.status||''), timeTxt: String(x.estimatedEndTime||x.duration||'')}));
}
function stedinPlaces(txt) {
  const j = JSON.parse(txt);
  if (!j || !Array.isArray(j.places)) throw new Error('unexpected Stedin payload');
  return j.places.map((p)=>({name: String(p.place||'').trim(), n: +p.count||1})).filter((p)=>p.name);
}
function stedinOutages(op, txt, place) {
  const arr = JSON.parse(txt);
  if (!Array.isArray(arr)) throw new Error('unexpected Stedin payload');
  return arr.map((x)=>gridRecord(op, {id: String(x.id||x.startTime+'|'+place),
    kind: /interruption|storing|outage/i.test(String(x.incidentType||'')) ? 'outage' : 'maintenance',
    energy: String(x.utility||'Electricity'), place,
    zips: Array.isArray(x.postalCodes) ? x.postalCodes : [],
    status: String(x.incidentType||''), timeTxt: String(x.timeIndication||'')}));
}
function enexisPlaces(txt) {
  // SSR list: <ol data-test="currentOutageLocationsList"> <a href="/storingen-en-onderhoud/<slug>">Name .. N storing(en)
  const m = txt.match(/data-test="currentOutageLocationsList"[\s\S]{0,30000}?<\/ol>/i);
  if (!m) return [];
  const out = [];
  const slugRe = /href="\/storingen-en-onderhoud\/([^"#?]+)"/g;
  let sm;
  while ((sm = slugRe.exec(m[0]))) {
    const slug = sm[1].toLowerCase();
    if (!out.some((p)=>p.slug===slug)) {
      const cm = m[0].match(new RegExp('href="/storingen-en-onderhoud/'+slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')+'"([\\s\\S]{0,800}?)</a>'));
      const cnt = cm ? (parseInt((cm[1].match(/(\d+)\s*storing/i)||[])[1]||'1', 10)||1) : 1;
      out.push({slug, name: titleCaseNL(slug), n: cnt});
    }
    if (out.length>=40) break;
  }
  return out;
}
function enexisOutages(op, txt, place) {
  // per-place tables: data-test="title-<year>-<id>-<field>" (header cells) and
  // "value-<year>-<id>-<field>" (row cells). Enexis names are inconsistent across
  // layouts (the live status text sits in the value "type" cell), so header and
  // value cells are kept apart and classified from the joined text.
  const out = [];
  const ids = new Set();
  const idRe = /data-test="(?:title|value)-(\d{4}-\d+)-[a-zA-Z]+"/g;
  let im;
  while ((im = idRe.exec(txt))) ids.add(im[1]);
  for (const id of ids) {
    const f = {}; // "T<field>" = header cell, "V<field>" = value cell (first occurrence wins)
    const cellRe = new RegExp('data-test="(title|value)-'+id+'-([a-zA-Z]+)"[^>]*>([\\s\\S]*?)</t[dh]>', 'g');
    let cm;
    while ((cm = cellRe.exec(txt))) {
      const key = (cm[1]==='title' ? 'T' : 'V') + cm[2].toLowerCase();
      if (!f[key]) f[key] = ' '+cm[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    const all = Object.values(f).join(' ');
    if (!all || /opgelost|resolved/i.test(all)) continue; // resolved entries are history, not active
    const ttype = (f.Ttype||'').trim(); const vtype = (f.Vtype||'').trim();
    const kind = /onderhoud|werkzaamheden|gepland/i.test(ttype+' '+vtype) ? 'maintenance' : 'outage';
    const status = (f.Vstatus||f.Vprogress||f.Vsituation||f.Tstatus||'').trim() ||
      (vtype && (!ttype || vtype.toLowerCase()!==ttype.toLowerCase()) ? vtype : '');
    const timeTxt = (f.Vendtime||f.Vexpectedendtime||f.Vduration||f.Vlooptijd||f.Vdatum||
      f.Tendtime||f.Texpectedendtime||f.Tduration||f.Tlooptijd||'').trim();
    out.push(gridRecord(op, {id: place+'|'+id, kind,
      energy: /gas/i.test(all) ? 'Gas' : 'Elektriciteit', place,
      zips: (all.match(ZIP_PLAIN_RE)||[]), status, timeTxt}));
    if (out.length>=12) break;
  }
  return out;
}
/* Coteq / Rendo: pages are bot-protected for datacenter IPs; when a response DOES
   get through, only extract the state + zip/city evidence (no per-event records). */
function parseGridGeneric(txt) {
  if (/__cf_chl|cf-challenge|challenge-platform|Just a moment|Attention Required|error code: \d/i.test(txt.slice(0, 4000))) {
    return {state: 'challenge', note: 'bot-check on their side (proxy IPs blocked) - use the link to check directly'};
  }
  const plain = txt.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n');
  const clear = /geen\s+(actuele\s+)?storing(en)?\s+bekend|er\s+zijn\s+momenteel\s+geen\s+storingen|geen\s+storingen\s+in\s+uw\s+gebied/i.test(plain);
  const zips = [...new Set([...plain.matchAll(ZIP_PLAIN_RE)].map((m)=>normZip(m[0])))].slice(0, 12);
  const cities = extractCities(plain).map((c)=>c.name).slice(0, 8);
  const st = clear ? 'clear' : (zips.length||cities.length ? 'data' : 'unknown');
  const note = clear ? 'site reports no outages right now' :
    (zips.length ? 'zip mentions: '+zips.slice(0, 6).join(', ') : cities.length ? 'places mentioned: '+cities.slice(0, 5).join(', ') : 'page loaded - check the source directly for detail');
  return {state: st, note, zips, cities};
}

const MEGA_DATE_RE = /\[(\d{1,2})-(\d{1,2})-(\d{4})\]([\s\S]{0,500}?)(?=\[\d{1,2}-\d{1,2}-\d{4}\]|$)/g;
function parseMegaStatus(res) {
  const op = (res.posts||[]).find((p)=>p.opener);
  const txt = op ? op.text : (res.fulltext||'').slice(0, 900);
  if (!txt) return null;
  let best = null;
  for (const m of txt.matchAll(MEGA_DATE_RE)) {
    const seg = m[4].replace(/\s+/g, ' ').trim();
    if (!seg) continue;
    best = {ms: Date.UTC(+m[3], +m[2]-1, +m[1]), dateTxt: m[1]+'-'+m[2]+'-'+m[3], txt: clamp(seg, 300)};
  }
  if (!best) return null;
  const head = (best.txt.match(/^[^.!?]*[.!?]/)||[best.txt])[0]; // first sentence decides
  const st = /geen\s+(algemene\s+)?probleme\s?n/i.test(head) ? 'clear' :
    /\b(probleme\s?n|storing|verstoring|onderhoud|haper|niet\s+(mogelijk|beschikbaar|bereikbaar)|werk(t|en)?\s+niet)\b/i.test(head) ? 'active' :
    'unknown';
  return Object.assign(best, {st});
}


/* v12.6: Freedom Internet publishes an RSS feed of its network outages and
   maintenance (freedom.nl/storingen/rss/feed.xml). Freedom rides on the SAME
   wholesale fiber layer Odido uses - KPN Netwerk NL (WBA / ODF handover) and
   Reggefiber (ON-NL) - plus Delta Fiber for its own footprint. When KPN or
   Reggefiber has a fault, Freedom posts it here with an official begin/end
   time BEFORE community topics spike, so this feed is the earliest
   machine-readable signal for the FTTH upstream layer. Each item is tagged
   with the network layer it mentions so the dashboard can group
   KPN/Reggefiber-layer events separately from Freedom-only ones. */
function stripHtmlish(s) {
  return String(s||'').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, '\'').replace(/&#38;/gi, '&').replace(/\s+/g, ' ').trim();
}
function parseFreedomRss(txt) {
  const cdata = (s)=>String(s||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
  const pick = (seg, tag)=>{
    const mm = seg.match(new RegExp('<'+tag+'[^>]*>([\\s\\S]*?)<\\/'+tag+'>', 'i'));
    return mm ? cdata(mm[1]) : '';
  };
  const items = [];
  for (const m of String(txt||'').matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    if (items.length >= 30) break;
    const seg = m[1];
    const title = stripHtmlish(pick(seg, 'title'));
    if (!title) continue;
    const link = stripHtmlish(pick(seg, 'link'));
    const cat = stripHtmlish(pick(seg, 'category'));
    const desc = clamp(stripHtmlish(pick(seg, 'description')), 400);
    const pub = stripHtmlish(pick(seg, 'pubDate'));
    const guid = stripHtmlish(pick(seg, 'guid')) || link;
    const when = pub && !isNaN(Date.parse(pub)) ? Date.parse(pub) : 0;
    const hay = title+' '+desc+' '+cat;
    // no \b after kpn: Freedom writes "KPNNetworkNL" as one word (verified in feed)
    const layer = /kpn|wba|odf/i.test(hay) ? 'kpn' :
      /reggefiber|on-nl|onnl/i.test(hay) ? 'reggefiber' :
      /\bdelta\b/i.test(hay) ? 'delta' : 'freedom';
    items.push({id: String(guid||link||title).slice(0, 120),
      title: clamp(title, 160), url: safeUrl(link), cat: clamp(cat||'storing', 24),
      txt: desc, when, layer,
      kind: /onderhoud|maintenance/i.test(cat+' '+title) ? 'maintenance' : 'outage'});
  }
  return items;
}

/* ---- Node-side shims (not in the browser file) ---- */
export function htmlToText(html) {
  return String(html||'')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, '\n')
      .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, '\'').replace(/&#38;/gi, '&')
      .replace(/&#(\d+);/g, (m, d)=>String.fromCodePoint(+d));
}
export function takeGeoCollected() {
  return GEO_COLLECT.splice(0, GEO_COLLECT.length);
}

export {
  OUTAGE_RE, SYMPTOMS, TRANSPORT_RE, classifySymptom, symptomTags, symLabel, classifyOutage,
  MO_CONTEXT_RE, MO_OUTAGE_STRONG_RES, MO_OUTAGE_WEAK_RES, MO_LOGIN_RES, moFlags, mijnOdidoSignal,
  detectTransport, DEV_T, detectDevices, classifyDeviceKind, extractVersions, verCmp,
  PROVN, NL_CITIES, NL_CITY_SET, extractZips, extractCities, extractProvinces, extractStreets,
  clamp, isStaffWord, SAFE_URL_RE, safeUrl,
  postDateMs, parseMegaStatus,
  normZip, titleCaseNL, ZIP_PLAIN_RE, gridRecord,
  lianderPlaces, lianderOutages, stedinPlaces, stedinOutages, enexisPlaces, enexisOutages, parseGridGeneric,
  findDeepKey, extSection, parseExternal,
  parseFreedomRss,
  parseOfficialUpdates, modelForVersion,
};
