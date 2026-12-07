# Security posture - Odido Community Monitor

The dashboard is a single-file HTML tool that ingests UNTRUSTED content
(scraped community pages via public CORS proxies, external tracker pages,
power-grid JSON, the hosted GitHub Actions snapshot, localStorage state)
and renders it for L1 agents. Everything below is implemented in
`index.html` / `scripts/fetch.mjs` / `scripts/lexicon.mjs` and kept
lint-clean under `eslint-config-google` (see README, "Code quality").

## OWASP Top 10 mapping

| Risk | Mitigation in this project |
| --- | --- |
| A01 Broken access control | No auth, no privileged APIs; the Actions workflow uses the least-privileged built-in `GITHUB_TOKEN` with `permissions: contents: write` only, and commits only `data/*.json`. |
| A02 Cryptographic failures | No secrets, no crypto, no sessions. All endpoints are `https://` (enforced by CSP `upgrade-insecure-requests` and the URL allowlist); proxied fetches send `credentials: "omit"` so no ambient cookies ever leave the machine. |
| A03 Injection (XSS, CWE-79) | Every interpolated untrusted value is HTML-escaped (`esc()`) before it can enter an `innerHTML` template; scraped URLs render only after a strict https-host allowlist (`SAFE_URL_RE`), which blocks `javascript:`/`data:`/open-redirect payloads. Connection-log and status lines use `textContent` only (no HTML parse path). |
| A04 Insecure design | Zero-dependency static site; no backend, no user input storage; the Actions fetcher is stateless apart from the committed JSON. |
| A05 Security misconfiguration | Strict CSP meta (`default-src 'none'`, `script-src 'unsafe-inline'` - required by the single-file design - `base-uri 'none'`, `form-action 'none'`, `object-src 'none'`, `frame-src 'none'`) with a fully enumerated `connect-src` inventory (10 CORS-proxy hosts + PDOK + RIPEstat + odido.nl + GitHub Pages/raw). `<meta name="referrer" content="no-referrer">` keeps local paths out of proxied requests (CWE-200). |
| A06 Vulnerable components | No npm dependencies at runtime; no external scripts, fonts or styles (subresource-integrity attack surface is zero by construction). Dev-only eslint is documented, never shipped. |
| A07 Auth failures | Not applicable (no authentication anywhere). |
| A08 Data integrity | The hosted snapshot is fetched same-origin from the Pages repo and validated (`Array.isArray(j.topics) && j.version`) before hydration; workflow commits are branch-protected by the repo owner. |
| A09 Logging failures | The connection log renders via `textContent` (CWE-117 log injection impossible) and is capped at 40 entries. |
| A10 SSRF | Not applicable client-side; the Action fetches a fixed, allowlisted source list (no user-supplied URLs reach `fetch`). |

## CWE-specific controls

| CWE | Control |
| --- | --- |
| CWE-79 XSS | central `esc()` on all untrusted interpolations; `SAFE_URL_RE` allowlist; `textContent` for logs/status; CSP as defense-in-depth. |
| CWE-1321 Prototype pollution | `safeParse()` / `jsonReviver()` drop `__proto__` / `constructor` / `prototype` keys at ANY depth on every JSON boundary (public proxies, PDOK/RIPEstat responses, hosted snapshot, localStorage via `loadJson`) - verified by an in-page self-test during development. |
| CWE-400 ReDoS | All ~120 regexes use bounded repetition, no nested quantifiers over shared classes; the deep-scan haystack is capped (`PARSE_CAP` 900 KB, deep-scan hay 14 KB). |
| CWE-1022 Reverse tabnabbing | every `target="_blank"` link carries `rel="noopener noreferrer"` (33/33 verified). |
| CWE-200 Information exposure | `referrer: no-referrer`; `credentials: "omit"` on all fetches; no telemetry, no third-party scripts. |
| CWE-117 Log injection | log lines are plain `textContent`; scraped text is length-clamped before logging. |
| CWE-20 Input validation | proxy responses pass content checks (`looksValid`/`contentOk` + per-source validators) before parsing; JSON shape is validated before use; string fields are clamped before render. |
| CWE-598 / open redirect | links from scraped pages are rewritten to `#` unless they point at an allowlisted https host. |

## Known, documented trade-offs

- `script-src`/`style-src` include `'unsafe-inline'` because the deliverable is
  ONE self-contained HTML file (hard requirement). The mitigations above keep
  untrusted data out of the parser paths that matter.
- `connect-src` lists ten public CORS-proxy hosts; they are third parties and
  could log requested URLs. They are used only as a FALLBACK (Pages mode makes
  zero proxy requests), only for the fixed public source list, never with
  cookies, credentials or referrers.
- GitHub Pages serves plain HTTP/2 without custom headers, so the CSP lives in
  a `<meta http-equiv>` tag rather than a true response header; `frame-ancestors`
  is therefore not settable (clickjacking risk is negligible for a local
  dashboard with no sensitive actions - the only "action" is copy-for-ticket).

## Reporting

This is an internal L1 support tool. If you find a vulnerability, open a
private security advisory on the repository instead of a public issue.
