# QA selector contract

Owner: QA (Susan). UI owner: John. PDF engine / redraw owner: David.

`qa/tests/` only uses the selectors in this file. Preference order is
`data-testid` first, then accessible role + name. Any change to a testid,
accessible widget name, or message region must be made here first and the
tests updated in the same change.

The release contract is **single current page only**: while a valid document is
open the viewer DOM and accessibility tree contain exactly one
`[data-testid="pdf-canvas"]` and exactly one
`[data-testid="annotation-layer"]` for the current page. Other pages' widgets
are unmounted, not hidden. Moving to another page or zooming replaces the
current page surface; widgets are then re-created with the accessible names
below and their edited values restored from PDF.js `annotationStorage`.

## 1. App shell selectors

All testids below are owned by John. `qa/tests/app-fixtures.js` maps each name
to `page.getByTestId(...)`.

| Purpose | Selector | Required behaviour |
| --- | --- | --- |
| File chooser | `[data-testid="file-input"]` | The real `<input type="file">` (hidden is fine). `setInputFiles` is used for every valid, invalid, replacement and saved-copy open. Should accept `.pdf` / `application/pdf`. |
| Document filename | `[data-testid="document-filename"]` | Trimmed text is the opened file's base name exactly (for example `qa-form-fixture.pdf`, `qa-form-fixture-filled.pdf`). When no valid document is open it must not claim a loaded file (for example `No document open`). |
| Current page input | `[data-testid="page-input"]` | Text input whose value is the 1-based current page number (`"1"`, `"2"`, `"3"`). `fill(value)` + `Enter` jumps to a valid page. An invalid entry (`0`, `abc`, `count + 1`) leaves the current page and canvas unchanged and reverts the input value to the current page number. Disabled when no valid document is open. |
| Total pages | `[data-testid="page-total"]` | Text is `of <n>` (for example `of 3`); `of 0` when no valid document is open. |
| Previous page | `[data-testid="prev-page"]` | Button (accessible name `Previous page`). Disabled on page 1. Clicking from page 2/3 moves to the previous page. |
| Next page | `[data-testid="next-page"]` | Button (accessible name `Next page`). Disabled on the last page. Clicking moves to the next page. |
| Zoom in | `[data-testid="zoom-in"]` | Button (accessible name `Zoom in`). Raises the zoom percentage and grows the canvas CSS size; current page stays the same. |
| Zoom out | `[data-testid="zoom-out"]` | Button (accessible name `Zoom out`). Lowers the zoom percentage and shrinks the canvas CSS size; current page stays the same. |
| Zoom level | `[data-testid="zoom-level"]` | Visible text contains a percentage such as `100%`. Parsed with `/(\d+(?:\.\d+)?)\s*%/`. |
| Save copy | `[data-testid="save-pdf"]` | Button (accessible name contains `Save copy`). Disabled until a supported document is ready and while saving. A successful activation triggers a normal browser download (`waitForEvent('download')`); a `blob:`/`a[download]` download is ideal. It must not open a native picker. Suggested filename is a distinct `.pdf` name (for example `<stem>-filled.pdf`), never the source filename. Blocked saves must not emit a download. |
| General status | `[data-testid="status-message"]` | Visible status text for page/zoom/save state. After a successful save it contains `/save|saved|download|copy/i`. It is not the error or script-message region. |
| Blocking error | `[data-testid="error-message"]` | Visible when opening fails (invalid file) or saving is blocked/rejected (including rejected field values on save). Text is plain language: for the renamed plain-text fixture it contains `PDF` plus a problem word such as `not valid`, `invalid`, `couldn't`, `cannot`, `corrupt` or `damaged`. Hidden when no blocking error is active; cleared by a subsequent valid open or corrected save. Tests expect one visible element at a time. |
| Script feedback | `[data-testid="script-message"]` | Dedicated live region (`role="alert"` or `role="status"` with `aria-live`) for `app.alert` messages, custom-handler output, script exceptions, forbidden-API warnings and interpreter timeouts. Single element; visible with the latest message text while active, hidden/empty when there is none. Field validation alerts (`app.alert` messages) clear when a corrected value commits or the document is replaced; engine-level warnings (script failure, forbidden API, timeout) may remain listed for the session until the document is replaced. It is separate from `error-message` (blocking field/document errors) and `status-message` (general status). |
| Current page canvas | `[data-testid="pdf-canvas"]` | Owned by David. Exactly one mounted while a valid document is open; visible, with a non-empty backing store and real rendered ink (tests sample pixels: > 2% non-white). Zero matches when no valid document is open or after an invalid file replaces/clears the view. |
| Current page annotation layer | `[data-testid="annotation-layer"]` | Owned by David. Exactly one mounted while a valid document is open; contains all widget controls for the current page only. Zero matches when no valid document is open. On page 3 of the multipage fixture it exists and contains zero `input`, `select` and `textarea` controls. |

## 2. Widget selectors and accessible names

Tests scope every widget to the current page's `annotation-layer` and use
Playwright role queries with accessible names:

| Field | Query | Notes |
| --- | --- | --- |
| Text fields | `getByRole('textbox', { name: ... })` | `input[type=text]` or `textarea` inside the annotation layer. |
| Checkboxes | `getByRole('checkbox', { name: ... })` | |
| Dropdown | `getByRole('combobox', { name: ... })` | Single-select choice widget. |
| List box | `getByRole('listbox', { name: ... })` | Multi-select choice widget; option values/labels are preserved from the PDF. |
| Radio group | `getByRole('radio', { name: /.+/ })` | All three radios must expose a non-empty accessible name. They must appear in PDF option order: **Email, Phone, Post** (index 0, 1, 2). |

Accessible-name rules (David, implemented in the frozen `src/pdf.js` and
re-applied after every render, redraw, page change and zoom):

1. If the widget has a `/TU` tooltip, use it; otherwise the label is the
   humanized PDF field name: split camelCase, underscores and hyphens into
   words and capitalize each word (`fullName` → `Full Name`, `referenceCode` →
   `Reference Code`, `promoCode` → `Promo Code`, `totalFees` → `Total Fees`,
   `feeA` → `Fee A`). The app sets this as each widget's `aria-label`. Tests
   accept either the raw camelCase field name or the humanized/split form
   case-insensitively with optional spaces/underscores/hyphens between words.
2. Radio buttons: the frozen app gives every radio in the group the group's
   humanized field label as its `aria-label` (base fixture `contactMethod` →
   `Contact Method` for all three). Tests select all radios with a non-empty
   accessible name inside the current `annotation-layer`, expect exactly three
   in PDF option order **Email, Phone, Post** (indices 0, 1, 2), and verify
   only one is checked. If a later build adds the option choice to each radio's
   name, the tests still pass as long as the three radios keep non-empty names
   and that order.
3. Choice widgets keep the PDF `/Opt` display/export labels as `<option>`
   text and value (`United Kingdom`, `United States`, `Canada`, `Germany`;
   `Mathematics`, `Computing`, `Literature`, `Physics`). The select itself
   exposes the humanized field label (`Country`, `Interests`).
4. Widgets must be standard interactive controls: Playwright `fill`, `check`,
   `uncheck`, `selectOption`, `inputValue`, `toBeEditable`, `toBeChecked` are
   used. Rejected input must stay visible in the control and editable.
   Formatted text fields switch from display to raw value on focus; scripted
   tests select-all with the keyboard before typing (`enterText` helper).

### Base multipage fixture (`qa-form-fixture.pdf`)

| Field name | Type | Printed label | Accessible-name pattern accepted by tests |
| --- | --- | --- | --- |
| `fullName` | text | Full name | `/full\s*name|fullName/i` (frozen app: `Full Name`) |
| `subscribe` | checkbox | Subscribe to updates | `/subscribe/i` (frozen app: `Subscribe`) |
| `contactMethod` | radio group (Email, Phone, Post) | Preferred contact method | all radios with a non-empty name, order Email → Phone → Post (frozen app: each `Contact Method`) |
| `country` | dropdown | Country | `/country/i` |
| `interests` | list box, multi-select | Interests | `/interests/i` |
| `referenceCode` | text (page 2) | Reference code | `/reference\s*code|referenceCode/i` (frozen app: `Reference Code`) |
| `newsletter` | checkbox (page 2) | Newsletter | `/newsletter/i` |

Page 1 holds the first five fields, page 2 holds `referenceCode` and
`newsletter`, page 3 has no fields. Tests assert that on page 2 the
`fullName` textbox is absent from the DOM/accessibility tree (count 0) and
that page 3's annotation layer contains zero form controls.

### Scripted fixtures (single page each)

Text widgets in `scripted-*.pdf` are matched by exact accessible name: either
the raw field name or the humanized form (for example `promoCode` or
`Promo Code`, `feeA` or `Fee A`). Anchoring keeps `evalProbe` from also
matching `Eval Probe Result`.

| Fixture | Field names (text widgets) |
| --- | --- |
| `scripted-calculations.pdf` | `qty`, `unitPrice`, `lineTotal`, `feeA`, `feeB`, `totalFees`, `formattedNumber`, `eventDate`, `promoCode`, `customTag` |
| `scripted-validation.pdf` | `requiredName`, `age`, `visitDate`, `zip`, `phone`, `email` |
| `scripted-forbidden.pdf` | `netProbe`, `domProbe`, `evalProbe`, `evalProbeResult` |
| `scripted-timeout.pdf` | `timeoutInput`, `afterTimeout` |
| `scripted-errors.pdf` | `safeField`, `afterError` |

## 3. Script-message and error-message semantics used in tests

| Scenario | Region asserted | Test expectation |
| --- | --- | --- |
| Invalid file opened (plain text renamed `.pdf`) | `error-message` | Visible, plain-language text contains `PDF` + problem word; hidden after valid file opens; no canvas/annotation layer mounted while invalid. |
| Successful save | `status-message` | Visible and mentions save/saved/download/copy. |
| Keystroke/validation rejection (`event.rc=false`) or `app.alert` | `script-message` (and `error-message` while the field error is live) | Visible with the alert text (`RequiredName is required.`, `Age must be between 18 and 120.`, `Promo code must be QA- followed by three digits.`, ZIP/phone/email/date messages); hidden after a corrected value commits. Bad text stays in the input and the input stays editable. |
| Save clicked while a rejected value is still present | `error-message` | Visible blocking error; zero downloads; bad text stays editable; hidden after correction, then save succeeds. |
| Custom handler fails (`qaStrictCheck` in `scripted-errors.pdf`) | `script-message` | For `ERR-1` the undefined helper produces a visible failure message matching `/qaStrictCheck|ERR|unsupported|undefined|script|error|failed/i`; `safeField` stays editable with `ERR-1`. Correcting to `OK-2` succeeds (no `aria-invalid`), assigns `Accepted: OK-2` via `event.value`, and the field stays editable; the earlier engine warning may remain listed. |
| Custom validate handler (`promoCode` in `scripted-calculations.pdf`) | `script-message` | `BAD` shows `Promo code must be QA- followed by three digits.` and stays editable as `BAD`; `qa-200` is normalized/assigned to `QA-200` and the message hides. |
| Forbidden API (`fetch`, `document`, `eval`) | `script-message` | Visible warning matches `/(unsupported|not supported|not allowed|blocked|forbidden|disabled|not available)/i` and names the API (`fetch`/network/HTTP, `document`/DOM, `eval`). Field stays editable with value preserved; no network request to `example.invalid`, no DOM attribute `data-qa-forbidden-dom`, `evalProbeResult` stays `Not executed`. |
| Interpreter timeout (`while(true)` on `timeoutInput` validate) | `script-message` | Visible warning matches `/(timed?\s*out|timeout|too long|exceeded|time limit|interrupted)/i` within the test timeout (< 20 s); app remains responsive (other fields editable, zoom works); `timeoutInput` keeps `trigger`. |
| Calculations/formats pending on Save | saved file + reopened UI | Saved `/V` values are raw unformatted values; saved `/AP` appearance streams contain display strings (`$37.50`, `$25.00`, `$1,234.50`, `Jan 15, 2027`, `QA-200`); fresh session shows display strings/values in inputs. |

## 4. Test file to selector map

| Test file | Shell selectors used | Widgets / messages used |
| --- | --- | --- |
| `01-multipage-render.spec.js` | file-input, document-filename, page-input, page-total, prev-page, next-page, pdf-canvas, annotation-layer | all page 1 fields; page 2 fields; page 3 zero fields; single-surface checks |
| `02-zoom.spec.js` | plus zoom-in, zoom-out, zoom-level | page 1 fields + page 2 fields after redraw |
| `03-fill-all-fields.spec.js` | navigation + zoom | all five field types, radio order, list multi-select |
| `04-save-reopen-roundtrip.spec.js` | save-pdf, status-message, download | all fields, fresh-session values/editability, pdf-lib + PDF.js file inspection |
| `05-invalid-file.spec.js` | file-input, error-message, save-pdf, page-total, zero canvas/layer | no stale widgets |
| `06-scripted-calculations.spec.js` | file-input, document-filename, page-total, pdf-canvas, annotation-layer, save-pdf, maybe script-message | scripted calculation/format/promo fields, script-message |
| `07-scripted-validation.spec.js` | plus save-pdf, error-message | validation fields, script-message, save-rejection error-message |
| `08-scripted-forbidden.spec.js` | file-input etc. | netProbe/domProbe/evalProbe/evalProbeResult, script-message |
| `09-scripted-timeout.spec.js` | plus zoom-in, zoom-level | timeoutInput/afterTimeout, script-message |
| `10-scripted-error-recovery.spec.js` | file-input etc. | safeField/safeStatus, script-message |

## 5. Changes requested / status

- All testids in this document are the agreed contract (John's shell testids
  plus `script-message`; David's `pdf-canvas` and `annotation-layer`).
- If David's landed redraw changes accessible widget names, radio naming or
  testids, update this file and the tests together and report the change to
  the coordinator.
