# Security

## Report a problem

Use **Security > Report a vulnerability** in this repository. Don't open a public issue for
internal or personal data that was published by mistake.

## Design

The site is static: it has no accounts, cookies, server code, or third-party scripts.

| Risk | Control | Reference |
| --- | --- | --- |
| Script injection | All data is inserted as text. The content security policy allows only this site's own scripts and requires Trusted Types. | CWE-79, ASVS 5.0 V1 and V3 |
| Unsafe links | Only `https:`, `tel:`, and plain `mailto:` links are rendered. External links use `noopener noreferrer`. | CWE-601, CWE-1022 |
| Internal data exposure | The updater copies named public fields only, and a test rejects any other field. | CWE-200, ASVS 5.0 V14 |
| Corrupt source data | The updater stops if the list shrinks sharply, and limits response size and time. | CWE-20, CWE-400 |
| Search privacy | Everything is matched in the browser. Only a full postcode goes to PDOK, without a street, house number, cookies, or a referrer. | CWE-359 |

GitHub Pages doesn't support custom response headers, so the policy is in a `<meta>` element.
That element can't set `frame-ancestors`, but the page has no actions that clickjacking could abuse.

## Accessibility

The page aims for WCAG 2.2 level AA. Check changes with [axe-core](https://github.com/dequelabs/axe-core)
in the light and the dark theme, and use the page with only a keyboard.
