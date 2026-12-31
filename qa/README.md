# PDFReader QA (`qa/`)

Independent QA owned by Susan. Nothing here imports application code. The
product contract was read from `docs/spec.md` and `docs/plan.md`: the five
standard AcroForm types are **text, checkbox, radio group, dropdown choice
and list choice**; the app opens one real multipage PDF, renders with PDF.js,
saves an editable copy and never writes the source.

## Run everything with one command

From the repository root, with the app served at the default URL
`http://127.0.0.1:4173/` (the launcher / Vite preview URL):

```sh
cd qa && npm test
```

From the repository root without changing directory:

```sh
npm --prefix qa test
```

`npm test` regenerates every fixture into `qa/fixtures/generated/` and then
runs the Playwright suite in `qa/tests/`.

- Against another port (for example the Vite dev server on `5173`), or a
  frozen candidate URL:
  `APP_URL=http://127.0.0.1:5173/ npm test` (PowerShell:
  `$env:APP_URL='http://127.0.0.1:5173/'; npm test`).
- Browser: on Windows the config uses installed Microsoft Edge (or Chrome if
  Edge is absent) via Playwright `channel`, so `playwright install` is not
  required. Override with `PW_CHANNEL=msedge|chrome|chromium`; `PW_CHANNEL=chromium`
  means Playwright's bundled browser. `HEADED=1` shows the browser.
- If nothing is listening at `APP_URL`, every test is **skipped** with an
  explanatory reason instead of failing, so fixture generation and test
  collection remain runnable while the app is pending.
- Dependencies resolve from the repository's existing `node_modules`
  (`pdf-lib`, `pdfjs-dist`, `playwright`). `qa/package.json` also declares them
  so `qa/` is self-describing; do not edit the root `package.json`.

Useful partial commands:

```sh
cd qa
npm run fixtures      # node fixtures/generate.js
npm run test:list     # Playwright --list (collection only, no app needed)
```

## Current readiness status

Last updated: 2026-12-30.

| Area | Status |
| --- | --- |
| Fixture generator (`fixtures/generate.js`, `fixtures/scripted-fixtures.js`) | **Passing** – generates 7 fixtures + `expected.json` deterministically; self-checks page count, fields, initial values, `/AA` JavaScript actions, document function tree and `/CO`. |
| Fixture sanity with PDF.js (`pdfjs-dist` 4.10.38) | **Passing** – all widgets and all `/AA` scripts plus document-level scripts are parsed on the expected pages (verified independently; see fixture hashes below). |
| Test collection (`npm run test:list`) | **Passing** – 15 tests in 10 files (7 original + 8 scripted-PDF tests). |
| Scripted fixtures against interpreter (`src/pdf-js-interpreter.js`, read-only Node harness) | **Passing** – document functions load; `AFSimple_Calculate` (PRD `37.5`, SUM `24.5`), `AFNumber_Format` (`$12.50`, `$1,234.50`), `AFDate_FormatEx` (`Jan 15, 2027`), `AFDate_Keystroke(2)` rejection, `app.alert` + `event.rc=false` + `event.value` normalization/formatting, forbidden-API lookup failures, and the step-limit timeout all execute correctly after the interpreter exposed `event`. |
| Full browser suite against the frozen candidate | **Passing – 15 passed, 0 failed (22.5 s)** – `15 passed (22.5s)` against the served build at `http://127.0.0.1:4173/` with parallel workers (8), run on 2026-12-30. Served asset hashes were identical before and after the run; see **Frozen candidate verification** below and `qa/evidence/frozen-candidate-run.txt`. |
| Manual Acrobat Reader / Narrator checks (A4/A7 portions), encrypted/XFA/signed fixtures | **Pending** – outside automation in this task. |

### Current fixture hashes (deterministic; also in `fixtures/generated/expected.json`)

| File | SHA-256 |
| --- | --- |
| `qa-form-fixture.pdf` | `a99c6654a9612dc400dd75814a3b32742416e51d690c2e057a099f1971ea4e14` |
| `invalid-text.pdf` | `acd2f9f75c98544111cf92d65678e004ba19554889a6c4f44d3b38fc286fb39c` |
| `scripted-calculations.pdf` | `7d1e67edde37cb09aa5913ddbc51bc44d9bd8dc8fda54128438a39d0e0c283a3` |
| `scripted-validation.pdf` | `86e0b9c6767f7c7926d98d72daa3c8e42ba243cf939cb3d46c65a073551e2240` |
| `scripted-forbidden.pdf` | `91e489a42b5ffaece91efd28ea30d8ed54bb87a0d6201b99a26f6d372fb6976a` |
| `scripted-timeout.pdf` | `d9a302ed4d7e2a22fc36543cb690f78414761ba193eeef57bb2aede5793b03e2` |
| `scripted-errors.pdf` | `8d00a1086d02d369944e2452b4fb3c50ec34262e7c4bbfda25a40823a81ca73e` |

`fixtures/generated/` is git-ignored and recreated by every `npm test`.

### Frozen candidate verification (2026-12-30)

- Served URL: `http://127.0.0.1:4173/` (the preview/launcher port).
- Command run from `qa/` (PowerShell):
  `$env:APP_URL='http://127.0.0.1:4173/'; npm test`
  which executes `node fixtures/generate.js && playwright test --config tests/playwright.config.js`.
  Because `http://127.0.0.1:4173/` is the default `APP_URL`, plain `npm test` targets
  the same candidate.
- Result: **`15 passed (22.5s)`** (8 parallel workers, 10 files, 0 failed, 0 skipped).
  Full raw output: `qa/evidence/frozen-candidate-run.txt`.
- Served/dist asset hashes measured before and after the run (identical; also
  identical to the served responses):

| Asset | Bytes | SHA-256 |
| --- | --- | --- |
| `index.html` | 13828 | `4ad313c90d73de1e54ba4c38330e4c917d58f45511363811208ca376075fdc39` |
| `assets/index-Cg9uQuRJ.js` | 972736 | `adabbb1ce06c4599d00e963aa4c9bba8c56a4be0637b5351630ece8e70bfa16b` |
| `assets/index-DIqs4lKe.css` | 130160 | `5f6eeb38698e7e0a1b2264ca79978e1b379a46307a359c800950d13ab12ac6c5` |
| `assets/pdf.worker.min-yatZIOMy.mjs` | 1375838 | `1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36` |

- Dist build timestamp observed: 2026-12-30 20:39:35 local.
- Fixture hashes regenerated during that run are the same seven hashes listed
  above.
- Failures: none in the final run. Earlier pre-freeze development runs exposed
  and helped fix: the missing `event` binding in the interpreter, formatted
  `/AP` values not persisted on save (fixed in `src/pdf.js` before the frozen
  build), a focus/select-all issue when typing into formatted fields (tests
  now use keyboard select-all `enterText`), and an async validation-commit race
  in the validation test (now waits for the blocking error to clear).
- Still pending manual checks: Acrobat Reader open/edit/save round trip,
  Narrator announcements and 200% browser zoom; encrypted/XFA/signed negative
  fixtures.

## What the suite covers

Selector contract: **`qa/SELECTORS.md`** (every selector the tests use, the
single-current-page rule, widget naming, and `script-message`/`error-message`/
`status-message` semantics).

| File | Coverage |
| --- | --- |
| `tests/01-multipage-render.spec.js` | Three-page render; filename; `of 3`; exactly one `pdf-canvas` + one `annotation-layer`; distinct non-blank page pixels; prev/next boundaries; page 2 has its own fields and `fullName` is absent (count 0, not hidden); page 3 has zero field controls; direct jump and rejection of `0`, `abc`, `4` without moving or changing pixels. |
| `tests/02-zoom.spec.js` | Zoom in twice / out twice; zoom percentage and canvas size grow/shrink; current page kept; edits survive zoom redraws; widgets stay inside the canvas box; page 1 and page 2 both exercised. |
| `tests/03-fill-all-fields.spec.js` | Fills text, checkbox, radio (only one selected, switching from Phone to Email), dropdown and multi-select list; edits page 2; edits survive page changes and zoom redraws. |
| `tests/04-save-reopen-roundtrip.spec.js` | Saves via the Save flow (immediately after the last text edit), captures the real download to disk, checks distinct `.pdf` name, status message, source file byte-identical/SHA-256 unchanged, saved copy re-inspected with pdf-lib (3 pages, editable fields, values, refreshed `/AP` appearances, active `/AS` states) and PDF.js (same widgets/values/options/checked radio), reopens in a fresh browser context and asserts values, checkbox/radio/dropdown/list state, and continued editability. |
| `tests/05-invalid-file.spec.js` | Plain text renamed `.pdf` is rejected with a plain-language `error-message`, Save disabled, zero canvas/annotation-layer; selecting the valid fixture afterwards works without restarting; replacing a valid document with the invalid file leaves no stale pages or fields. |
| `tests/06-scripted-calculations.spec.js` | `AFNumber_Keystroke`/`AFNumber_Format`/`AFSimple_Calculate` (`PRD` + `SUM`), `AFDate_FormatEx("mmm d, yyyy")`, custom format handler using document function `qaFormatTag` (`event.value` assignment), custom validate handler using `qaNormalizePromoCode`/`qaIsPromoCode` with `app.alert` + `event.rc=false` and normalization assignment (`qa-200` → `QA-200`); recalculation on change and immediately before save; saved `/V` raw values vs `/AP` formatted display; reopen in fresh session shows display while file holds raw values; reopened copy recalculates again. |
| `tests/07-scripted-validation.spec.js` | Required, number/range, date (`AFDate_Keystroke(2)`), ZIP, phone and email rejection with alerts; bad input stays editable and preserved; correcting clears `script-message`; saving with a rejected value is blocked (`error-message`, zero download), then succeeds after correction. |
| `tests/08-scripted-forbidden.spec.js` | `fetch`, `document` and `eval` probes: each blocked with a clear unsupported-API warning in `script-message`; field stays editable and value preserved; no `example.invalid` request, no DOM attribute mutation, `evalProbeResult` remains `Not executed`. |
| `tests/09-scripted-timeout.spec.js` | Infinite loop validate handler is interrupted within the step/wall limit; warning in `script-message`; value preserved and editable; other fields and zoom still respond. |
| `tests/10-scripted-error-recovery.spec.js` | Custom handler/doc function fails for `ERR-1` (undefined helper call); clear `script-message`; field stays editable with `ERR-1`; correcting to `OK-2` succeeds without `aria-invalid` and assigns `Accepted: OK-2` via `event.value`. |

Additional Node-side assertions live in `tests/pdf-inspect.js`: pdf-lib form /
appearance inspection (`decodePDFRawStream`) and PDF.js legacy annotation
inspection. The base fixture and saved copy are checked with both readers.

## Fixtures

Generated into `qa/fixtures/generated/`:

- **`qa-form-fixture.pdf`** – 3 pages (US Letter). Page 1 all five field types:
  `fullName` text (`Ada Lovelace`), `subscribe` checkbox (unchecked),
  `contactMethod` radio group Email/Phone/Post (selected `Phone`), `country`
  dropdown UK/US/Canada/Germany (selected `United Kingdom`), `interests`
  multi-select list Mathematics/Computing/Literature/Physics (selected
  `Mathematics`). Page 2: `referenceCode` text (`REF-000`), `newsletter`
  checkbox (checked). Page 3: no fields. `expected.json` records every initial
  value and the fixture hashes.
- **`invalid-text.pdf`** – UTF-8 plain text with a `.pdf` extension (does not
  start with `%PDF-`).
- **`scripted-calculations.pdf`** – 1 page, real AcroForm JavaScript actions
  attached in field `/AA` dictionaries, document functions in
  `Catalog /Names /JavaScript`, calculation order in AcroForm `/CO`:
  - `qty` (`AFNumber_Keystroke(0, 0, 0, 0, "", true)`), `unitPrice`
    (`AFNumber_Keystroke(2, 0, 0, 0, "$", true)` + `AFNumber_Format(2, 0, 0, 0, "$", true)`)
  - `lineTotal` → `AFSimple_Calculate("PRD", ["qty", "unitPrice"])` + `AFNumber_Format`
    (`$37.50` for 3 × 12.5)
  - `feeA`, `feeB` (`AFNumber_Keystroke`), `totalFees` →
    `AFSimple_Calculate("SUM", ["feeA", "feeB"])` + `AFNumber_Format`
  - `formattedNumber` initial raw `1250.5` → display `$1,250.50` via
    `AFNumber_Format`; keystroke `AFNumber_Keystroke`
  - `eventDate` initial raw `12/31/2026` → `/F` `AFDate_FormatEx("mmm d, yyyy")`
    displays `Dec 31, 2026` (format `Ex` avoids index-table differences between
    Acrobat's preset table and the app interpreter's table)
  - `promoCode` `/K` + `/V` custom handler calls document functions
    `qaNormalizePromoCode` (trim + uppercase) and `qaIsPromoCode` (exactly
    `QA-` + 3 digits). Invalid values call
    `app.alert("Promo code must be QA- followed by three digits.")` and set
    `event.rc = false`; valid values assign the normalized code back with
    `event.value = code` (`qa-200` → `QA-200`)
  - `customTag` `/F` custom format handler calls document function
    `qaFormatTag` and assigns `event.value` (`alpha` → `TAG-ALPHA`)
  - Document functions: `qaNormalizePromoCode`, `qaIsPromoCode`, `qaFormatTag`.
- **`scripted-validation.pdf`** – 1 page, `/K` + `/V` handlers (guarded with
  `if (event.willCommit == false) { return; }` so character-by-character
  engines only judge committed values):
  - `requiredName` (required flag set): empty → `RequiredName is required.`
  - `age`: `abc` → `Age must be a number.`; below 18 / above 120 → `Age must be between 18 and 120.`
  - `visitDate`: `AFDate_Keystroke(2)` (`mm/dd/yy`), rejects `13/40/26`
  - `zip`: 5 digits → `ZIP code must be 5 digits.`
  - `phone`: `ddd-ddd-dddd` → `Phone number must be 10 digits in the form 555-010-1234.`
  - `email`: `local@domain.tld` → `Email must look like name@example.com.`
  - Document functions: `qaDigitsOnly`, `qaIsZip`, `qaIsPhone`, `qaIsEmail`.
- **`scripted-forbidden.pdf`** – 1 page: `netProbe` calls
  `fetch("https://example.invalid/qa-forbidden")`; `domProbe` calls
  `document.body.setAttribute("data-qa-forbidden-dom", "executed")`;
  `evalProbe` calls `eval('this.getField("evalProbeResult").value = "EVAL_EXECUTED";')`
  (`evalProbeResult` initial `Not executed`). None of the probes are expected
  to execute.
- **`scripted-timeout.pdf`** – 1 page: `timeoutInput` has a `/V` handler
  `var n = 0; while (true) { n = n + 1; }`; `afterTimeout` is the
  responsiveness check field.
- **`scripted-errors.pdf`** – 1 page: `safeField` `/K` + `/V` calls document
  function `qaStrictCheck(event.value)` and assigns the result through
  `event.value`. For values starting with `ERR`, `qaStrictCheck` calls an
  undefined helper (`qaStrictCheckFailed`), producing a runtime script
  failure; for other values it returns `Accepted: <value>` (idempotent for an
  already-prefixed value). `afterError` is the responsiveness check field.

Scripts use the conservative subset supported by the bounded interpreter:
`==`/`!=` instead of strict equality, array literals instead of `new Array`,
no `this`, no `throw`/`try`, and no host objects. Custom handlers rely on
`event.value`, `event.rc` and `event.willCommit`; the interpreter must bind
`event` in action scope for these to run.

### Expected script semantics for the interpreter/UI

- Raw field values live in `/V`; formatted display lives in the widget
  appearance (`/AP`) and in the input the user sees. Saving must not overwrite
  raw `/V` with the display string. Reopening the saved copy must show the
  display string while the file still holds raw `/V` (verified with pdf-lib and
  PDF.js).
- `event.value` inside a script is the proposed raw field value; `event.rc =
  false` rejects the commit; assigning `event.value = ...` replaces the
  field's value (normalization/custom format). Cross-field calculations use
  `AFSimple_Calculate` over the raw values of the named fields.
- Calculations run on blur/change of an input and must be brought up to date
  before serialization when Save is clicked directly after an edit.
- `app.alert(message)` surfaces in `script-message`; `event.rc = false`
  rejects the value without reverting or clearing the visible bad text, keeps
  the field editable, and blocks saving while the rejected text remains.
  Field validation alerts clear when a corrected value commits; engine
  warnings (script failure, forbidden API, timeout) may remain listed for the
  session until the document is replaced.
- Forbidden APIs are blocked with an unsupported-API warning in
  `script-message` and never execute their side effect.
- Runaway scripts are interrupted by the interpreter timeout with a clear
  warning; the app stays responsive and preserves the field value.

## Notes and assumptions

- `docs/spec.md` and `docs/plan.md` were present and read; no extra field-type
  assumption was needed.
- Tests assume `save-pdf` triggers an ordinary browser download (captured with
  Playwright's `download` event), not a native file picker.
- Tests assume the app shell is served over loopback at `APP_URL` and that
  opening is driven through the real hidden file input.
- The manual Acrobat Reader round trip and Narrator/200% zoom checks remain
  manual release activities; this suite automates the browser-side round trip
  and independent PDF inspection.
