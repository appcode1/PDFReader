# PDFReader

A local, offline web app for viewing PDFs, filling their built-in (AcroForm) fields, and
downloading an editable filled copy. It runs on your Windows PC, serves its own bundled
assets on `127.0.0.1` only, and never uploads a document or field value anywhere.

- [Quick start](#quick-start)
- [Offline setup](#offline-setup)
- [Using PDFReader](#using-pdfreader)
- [Saving a copy and unsaved-changes warnings](#saving-a-copy-and-unsaved-changes-warnings)
- [Errors, warnings and script messages](#errors-warnings-and-script-messages)
- [Supported PDFs and limitations](#supported-pdfs-and-limitations)
- [PDF JavaScript, validation and calculations](#pdf-javascript-validation-and-calculations)
- [Architecture and ownership](#architecture-and-ownership)
- [Accessibility](#accessibility)
- [Browser requirements](#browser-requirements)
- [Troubleshooting](#troubleshooting)
- [Installed versions](#installed-versions)

## Quick start

Double-click **`Start-PDFReader.cmd`**.

The launcher:

1. Checks that Node.js is installed (only needed to build and serve the app locally).
2. Installs npm dependencies if `node_modules` is missing (first-time setup only; needs internet once).
3. Builds the app into `dist/` with `npm run build`.
4. Starts `vite preview` bound to `http://127.0.0.1:4173/` and opens that address in your default browser.

Keep the launcher window open while you use the app; press `Ctrl+C` or close the window to stop it.
The built `dist/` folder contains every runtime asset (PDF.js, its worker, fonts, CMaps and the
script interpreter worker) locally, so opening and using the app needs no internet connection.

### Manual commands

```bat
npm install          :: first-time setup only
npm run build        :: production build into dist/
npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
npm run dev          :: optional development server on http://127.0.0.1:5173/

:: serve an existing build on another free loopback port (e.g. a frozen candidate)
npm run preview -- --host 127.0.0.1 --port 4517 --strictPort
```

After `npm run build`, you can disconnect from the internet and use the preview server or the
launcher. Nothing is fetched from a CDN or any remote service. `npm run preview` serves the existing
`dist/` as-is without rebuilding it; the launcher always builds first.

## Offline setup

- **Internet is needed only once**, to run `npm install` and download npm packages. Everything the
  app needs at runtime is bundled into `dist/`.
- **The server listens on loopback only** (`127.0.0.1`). No telemetry, accounts, API keys or remote
  services are used.
- **Documents stay in the browser.** The selected file is read with `File.arrayBuffer()` inside the
  browser; its bytes and field values are never sent to the local server or anywhere else. The only
  network requests the app makes are for its own static assets on `127.0.0.1`.
- **Save copy lets you name the file and choose where to save it.**
  - In Chrome/Edge the button (or `Ctrl+S`) opens the native **Save As** picker with a suggested
    filename such as `report-filled.pdf`. You choose both the folder and the filename there; the
    app writes the PDF bytes to the selected file handle and only clears **Unsaved edits** after the
    write completes.
  - In browsers without the File System Access picker (or contexts where it is blocked), an in-app
    **Name your PDF copy** dialog asks for the filename first (validating Windows-invalid characters,
    reserved names, appending `.pdf` if omitted and rejecting the source filename), then downloads
    the copy to the browser's Downloads folder. Cancelling either picker/dialog keeps your edits and
    unsaved badge intact and saves nothing.

## Using PDFReader

| Action | How |
| --- | --- |
| Open a PDF | **Open PDF** / **Choose a PDF**, drag and drop a `.pdf` anywhere on the window, or `Ctrl+O`. Only one document is open at a time. |
| Go to another page | **Previous page** / **Next page** buttons, `←` / `→` when focus is not in a text field, or type a page number and press `Enter` / **Go**. |
| Zoom | **Zoom in** (`×1.25`), **Zoom out** (`÷1.25`), or **Fit page** (fits the current page in the window). Zooming keeps the current page. |
| Fill fields | Click/tap a form widget and type or choose. Edits survive page changes and zoom redraws. |
| Save a copy | **Save copy** or `Ctrl+S`. Choose the filename and folder in the native Save As picker (Chrome/Edge), or edit the filename in the in-app dialog fallback. The suggested name is distinct from the source, e.g. `report.pdf` → `report-filled.pdf` (if the source already ends in `-filled`, `-edited` is used instead). |
| Print static PDF | **Print** or `Ctrl+P`. Builds a flattened, non-editable static PDF of **all pages** with the filled values (AcroForm, hybrid and pure/encrypted XFA) and saves it through the same filename/location picker or fallback dialog, suggesting `<name>-printed.pdf`. The editable document and its **Unsaved edits** state are left unchanged; the original file is never modified. |

- The header shows the current filename and an **Unsaved edits** badge once anything is edited. For a
  hybrid XFA document it also shows an **AcroForm view** badge.
- Only the **current page** exists in the viewer: other pages are not present as hidden or offscreen
  elements, so screen readers and keyboard focus only see the page on screen.
- Field labels come from the PDF's tooltip (`/TU`) when present; otherwise the field name is
  humanised (for example `fullName` → "Full name", `referenceCode` → "Reference code").
- PDFs without form fields remain fully readable and can still be saved as a copy.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+O` | Open a PDF |
| `Ctrl+S` | Save copy (when a document is ready and saving is not blocked) |
| `←` / `→` | Previous / next page when focus is not in a field or button |
| `Enter` in the page box | Jump to that page |
| `Tab` / `Shift+Tab` | Move through toolbar, fields and feedback controls (visible focus ring) |
| `Esc` | Close the unsaved-changes dialog without discarding edits |

At 200% browser zoom the toolbar wraps and every control remains reachable.

### What happens with bad input

- **Invalid page numbers** (`0`, non-numeric, `count + 1`, etc.) are rejected: the page does not
  move, the input reverts to the current page number, and a short message is announced next to the
  page box.
- **Empty files, non-PDF files, damaged/truncated files, password-protected files that require an
  open password, and XFA forms that cannot be rendered** are rejected with a plain-language error in
  the blocking error region. The previous document is cleared so stale pages or fields are never
  shown under a new filename, and you can immediately choose another file without restarting.
- **Encrypted PDFs that open without a password** (permission-protected forms, such as official
  IRCC XFA forms `pdf-files/imm0008e.pdf` and `pdf-files/cit0002e.pdf`) are decrypted by PDF.js
  automatically, so they **open, render, navigate and accept edits**. For encrypted pure-XFA forms
  an up-front persistence preflight decides whether **Save copy** is safe: verified forms (including
  both IRCC files) can be edited, saved as a distinct filled copy that **keeps the original
  encryption**, and reopened with the edits intact. If the preflight cannot prove a round trip for
  an encrypted form, **Save copy** is disabled with a visible reason and edits stay in the session;
  the source file is never modified.
- **Digital signatures**: an ordinary signed PDF can be opened and viewed, but **Save copy** is
  disabled so the signature is not invalidated. A certification signature whose DocMDP permissions
  allow form filling (for example `imm0008e.pdf`) permits saving form-field/XFA edits as an
  incremental update that leaves the original signed revision intact; the app shows a notice and
  does not assess signature validity.
- **Render failure**: the blocking error region identifies the affected page and offers **Retry**;
  page and zoom controls stay usable. Your edits are retained.
- **Save failure**: no download is produced, edits remain in place, and **Retry save** is offered.
  **Save copy** is also disabled (with its reason shown and announced) whenever the engine reports
  that saving is not allowed for the document.

### XFA forms

PDFReader handles three XFA cases and never shows a blank success state:

| Document | How it is shown | Saving |
| --- | --- | --- |
| **Pure dynamic XFA** (XFA form with no AcroForm fields and `/NeedsRendering`) | Rendered from the XFA layout by PDF.js's XFA layer as a normal single current page (one `.pdf-page` wrapper with a blank `pdf-canvas` and an `annotation-layer`/`.xfaLayer` holding native text, text-area, checkbox, radio and select controls with accessible labels). Navigation, zoom, dirty tracking and unsaved-edit protection work as for AcroForm pages. | Before enabling Save, the engine runs an up-front persistence preflight on a private probe copy of the document. **Save copy** is enabled only when the edit round-trip into the XFA datasets is proven for that document (`xfa.canSave === true`). If it is not proven (for example a minimal XFA form with unsupported data bindings), **Save copy** is disabled immediately with the specific reason in the notice region, status line, button title and `aria-describedby`; `Ctrl+S` is a no-op that shows and announces the same reason. No lossy copy is ever downloaded and edits/dirty state stay intact. |
| **Hybrid XFA** (XFA data alongside AcroForm fields) | Shown as the **AcroForm view**: the normal AcroForm widgets and single-page canvas/annotation layer. An **AcroForm view** badge appears in the header, the phrase appears in the status line and accessible opening announcement, and a non-blocking notice warns that this PDF contains both XFA and AcroForm data: edits are saved to the AcroForm fields, and XFA-only layout, calculations and data may differ or diverge from the saved AcroForm view. | Follows normal AcroForm save capability (`xfa.canSave`); when the engine reports it cannot save, Save is disabled with the reason shown. Always review the saved copy for divergence between XFA and AcroForm content. |
| **Unsupported / unrenderable XFA** (static XFA, missing `/NeedsRendering`, missing font resources, or XFA features PDF.js 4.10.38 does not support) | Opening fails with a blocking error in `error-message` explaining that the PDF contains an XFA form that could not be rendered and listing the likely causes. No document is reported as loaded (no canvas, no save), and another file can be opened immediately. If the engine ever opens an XFA document with `supported = false` or with no viewable content, the UI clears it and shows the same blocking XFA render error instead of a blank viewer. | Disabled (no document is open). |

XFA notices (explanations, save-disabled reasons and hybrid divergence warnings) are non-blocking
and appear in `script-message`; blocking XFA failures appear in `error-message`; general state
(including "AcroForm view" and "Saving disabled") appears in `status-message`.

Offline XFA samples that exercise these paths (only redistributable PDF.js test fixtures are kept
in the repository, under `qa/fixtures/samples/`):

- `xfa_filled_unsigned.pdf` — a real unsigned pure dynamic XFA form (7 pages, 64 controls on page
  one). It renders in the XFA layer; edits to the textarea, visible text and select controls are
  saved into the decoded XFA datasets and restored when the downloaded copy is reopened. **Save
  copy** is enabled only while that round trip is proven for the document.
- `xfa_filled_imm1344e.pdf` — the signed variant. It renders for reading, but **Save copy** is
  disabled with a visible signature reason and `Ctrl+S` never downloads.
- `hybrid-test.pdf` — a real hybrid XFA + AcroForm document shown in **AcroForm view** with the
  divergence warning; saving writes both the AcroForm values and the XFA datasets.
- `xfa_issue14315.pdf` — renders real XFA content, but has no writable datasets packet, so **Save
  copy** is disabled with that reason.
- `xfa_issue22023.pdf` and `xfa_without_dr_fonts.pdf` — unrenderable XFA samples; each shows the
  clear blocking XFA render error in `error-message` (never a blank success).

QA's synthetic XFA fixtures additionally cover a two-page pure dynamic form, an external-reference
fixture (which must render without fetching `example.invalid` or any other external resource), a
hybrid fixture, and placeholder-only / missing-template fixtures that must be rejected with the
blocking XFA render error.

## Saving a copy and unsaved-changes warnings

- **Save copy** first asks where to save and what to call the file: Chrome/Edge open the native
  **Save As** picker (suggested name `report-filled.pdf`, editable filename and folder); other
  browsers use the in-app filename dialog and then download to their Downloads folder. After a
  destination is chosen, the PDF engine validates all fields and pending edits (including the edit
  still focused) and serializes the document. The source file is never modified or overwritten.
- If the native picker or dialog is cancelled, nothing is saved, edits remain and the **Unsaved
  edits** badge stays visible. Cancelling the picker therefore never loses work.
- The copy keeps pages, form fields and their values editable (it is not flattened) and is intended
  to open for further editing in Adobe Acrobat Reader.
- **Print** creates a separate **static PDF** of the whole document: every page is printed with the
  current filled values (AcroForm/hybrid pages with PDF.js print rendering + `annotationStorage`;
  pure/encrypted XFA pages by rendering the XFA layout with its current values and rasterising it),
  then assembled into a new image-only PDF with no interactive fields. It uses the same
  filename/location picker or fallback filename dialog (suggesting `<name>-printed.pdf`). The
  editable document, its unsaved-edits badge and the source file are unchanged — save the editable
  copy separately if you want to keep editing later.
- **Rejected values block saving**: if validation fails, no file is written, the blocking error
  region lists every issue, inline messages appear next to the offending fields (including fields on
  other pages, with a **Show field** button), and the values you typed stay visible and editable so
  you can correct them. Fixing the value clears the error; saving again works immediately.
- **Unsaved edits are protected**:
  - Selecting another file while edits are unsaved opens an in-app **Discard unsaved edits?** dialog.
    **Keep editing** leaves the current document and values untouched; **Discard edits and continue**
    opens the new file (or shows an error if the new file is invalid).
  - Closing or reloading the tab with unsaved edits triggers the browser's standard leave warning
    (`beforeunload`).
- After a successful save the dirty badge clears and the status line reports the chosen filename.
  With the native picker the file is written through the selected file handle (the chosen name is
  remembered for the next save of that document); with the fallback download, check the browser's
  Downloads folder.

## Errors, warnings and script messages

The UI keeps three visually and semantically distinct feedback channels, each a live region:

| Region | Test id | Style / role | Used for |
| --- | --- | --- | --- |
| Blocking error | `error-message` | Red banner with left bar, `role="alert"` | File/open failures (including unrenderable XFA forms and XFA load failures), render failures, save failures, and field/document validation errors that block saving. Includes inline field bubbles (`aria-invalid` + `aria-describedby`) and a **Show field** action. |
| Script feedback | `script-message` | Amber panels (warnings/notices) and blue panels (document messages), `role="status"` / polite | Non-blocking notices: XFA explanations, save-disabled reasons (including unsigned/signed persistence limits), hybrid XFA divergence warnings, unsupported PDF JavaScript APIs, interpreter limits/timeouts, script exceptions, and plain-text `app.alert` / custom-handler messages. Has a **Dismiss** button; script-driven notices also clear automatically when a later script run succeeds. |
| General status | `status-message` | Footer text, `role="status"` | Page, zoom, opening, dirty and saved/download status, plus **AcroForm view** for hybrid XFA documents and **Saving disabled** when Save is blocked. |

- **Blocking errors** prevent an operation (opening, rendering or saving).
- **Warnings and script messages are non-blocking**: they never disable **Save copy** and never
  produce a download. Only a failed validation rule or explicit `event.rc = false` rejection blocks
  a save; an `app.alert` on its own does not.
- Warnings state which action was skipped or left unverified. Skipped checks are never reported as
  passed.
- Inline field errors are attached to the widget's `aria-describedby`/`aria-invalid`, drawn as a red
  bubble beside the field on the PDF page, and listed in the blocking error region with the field
  name and page.

## Supported PDFs and limitations

### Supported

- Standard **AcroForm** PDFs with one or more pages (including PDFs with no form fields).
- Form widgets rendered by PDF.js's annotation layer with native browser controls:
  - **Text** fields (single-line and text areas; multi-line editing supported)
  - **Checkboxes**
  - **Radio button groups**
  - **Dropdowns** (single-select choice fields)
  - **List boxes** (including multi-select)
- Filling fields, moving between pages, zooming, and saving an editable copy with field values
  preserved and refreshed appearances.
- **Pure dynamic XFA** forms rendered as an XFA layout with native controls (when the engine proves
  that edits persist after reopening; otherwise Save is disabled with an explanation), and
  **hybrid XFA** documents shown as the **AcroForm view** with a divergence warning. See
  [XFA forms](#xfa-forms).
- Permission-protected PDFs encrypted with an empty user password (for example official IRCC XFA
  forms): open, render, navigate and edit; encrypted pure-XFA forms whose persistence preflight
  proves a save/reopen round trip can be saved as a new encrypted copy (PDF.js keeps the original
  Standard encryption). Other encrypted forms open read/fill-only with Save disabled and a reason.
- Plain-language rejection of empty, non-PDF, damaged/truncated, password-required and unrenderable
  XFA files.
- Standard Acrobat form JavaScript validation/calculation/format helpers as described below.

### Not supported / blocked

- **Unrenderable XFA forms** — static XFA, XFA missing the `/NeedsRendering` flag, XFA with missing
  font resources, or XFA features not supported by PDF.js 4.10.38 are rejected at open with a
  blocking explanation. XFA-only scripting/calculations are not run in the hybrid AcroForm view; a
  hybrid document is saved as its AcroForm representation and its XFA datasets may diverge.
- **Saving XFA documents whose edits are not proven to persist after reopening** — Save is disabled
  with the engine-provided reason; see [XFA forms](#xfa-forms).
- **Password-protected PDFs that require an open password** — rejected at open; there is no password prompt. Encrypted PDFs with an empty user password open and can be filled; saving is enabled only for encrypted pure-XFA forms whose persistence preflight proves edits survive reopening (verified for `imm0008e.pdf` and `cit0002e.pdf`), otherwise Save is disabled with a reason.
- **Digital signatures** — workflows are out of scope. A PDF with a detected signature opens for
  reading, but saving is blocked so the signature is not invalidated. Signature validity is never
  promised or assessed.
- **Scanned pages without widgets** — view-only; no OCR.
- **Arbitrary page editing, flattening, redaction, merging, printing controls** — out of scope.
- **Arbitrary PDF JavaScript execution** — PDF scripts are never run by the browser's JavaScript
  engine. They are interpreted only inside a dedicated module Web Worker with no host objects,
  network, DOM or storage access; no `eval`, `Function` or dynamic code generation is used, ambient
  network/DOM globals (`fetch`, `XMLHttpRequest`, `WebSocket`, `document`, `window`, storage, …) are
  cleared and made non-writable in the worker, and stale worker replies are discarded. Submission
  actions, arbitrary network calls, DOM access and unsupported APIs are unavailable and produce a
  non-blocking warning naming the API.
- **Non-standard or unrecognised script syntax / APIs** — skipped with a non-blocking warning that
  identifies the affected action and says its result is unverified. Independent rules still run.

## PDF JavaScript, validation and calculations

PDF field and document actions (keystroke, format, validate, calculate, blur) are extracted as data
and interpreted by `src/pdf-js-interpreter.js` inside a dedicated module Web Worker
(`src/pdf-js-worker.js`). No `eval`, `Function`, or dynamic code generation is used, and the worker
has no document/network/storage objects. The authoritative, verified reference for the supported
surface, isolation guarantees, counting rules and boundary tests is
[docs/script-limits.md](docs/script-limits.md).

- **Supported language subset**: a practical JavaScript subset — variables, functions (including
  document-level functions), `if`/`else`, `for`/`while`/`do` loops, arrays/objects, strings,
  numbers, booleans, arithmetic/comparison/logical operators, `typeof`, `new Date(...)`, and the
  allowlisted built-ins (`String`, `Number`, `Boolean`, `Math`, `parseInt`, `parseFloat`, `isNaN`,
  `isFinite`, `Date`, etc.). Unsupported syntax/APIs produce a warning rather than running.
- **Event and app model**:
  - Field handlers see `event.value` (read/write) and `event.rc` (`false` rejects the value).
  - `app.alert(message)` displays plain text as a non-blocking document message.
  - Document-level functions and custom handlers can assign to `event.value`, including other
    fields, and a thrown error is surfaced as a message without losing the user's input.
- **Acrobat-style helpers**:
  - `AFNumber_Keystroke`, `AFNumber_Format`
  - `AFPercent_Keystroke`, `AFPercent_Format`
  - `AFDate_Keystroke`, `AFDate_KeystrokeEx`, `AFDate_Format`, `AFDate_FormatEx`
  - `AFSpecial_Keystroke`, `AFSpecial_Format`
  - `AFRange_Validate`
  - `AFSimple_Calculate` (`SUM`, `PRD`, `AVG`, `MIN`, `MAX`)
  - `AFMergeChange`, `AFMakeNumber`, `AFMakeArrayFromList`
- **Validation**: required flags plus number, range, date, ZIP, phone and email rules are checked on
  commit (blur/change) and again across all pages — including any pending focused edit — before
  saving. Rejected input stays visible and editable, with its reason shown in `script-message` and,
  for blocking rule failures, in `error-message`.
- **Formatting and calculations**: display formatting is kept separate from the underlying raw
  value. Dependent fields are recalculated on accepted changes and before serialization; calculated
  and formatted values are persisted into the saved, editable PDF.
- **Isolation and stale results**: scripts run in a dedicated module Web Worker. The main thread
  enforces the wall-clock timer and terminates the worker on expiry; `destroy()` terminates it as
  well. Stale replies are discarded after edits, field/document changes, renders or session
  destruction. See [docs/script-limits.md](docs/script-limits.md) for the full guarantees.
- **Enforced limits** (verified against the current engine; see
  [docs/script-limits.md](docs/script-limits.md) for counting rules):
  - **1,000 ms wall-clock** per worker request (one `init` request for all document scripts, and one
    timer per action: `keystroke`, `validate`, `format`, `calculate`, `blur`). On expiry the worker
    is terminated, the result discarded, a fresh worker is created lazily for the next action, and a
    warning is reported.
  - **100,000 interpreter steps** per document script and per action invocation (a 100,001st step
    aborts with a limit warning).
  - **65,536 UTF-16 code units** per action or document script; **262,144** total document-script
    characters; at most **64** document scripts.
  - Call depth **64**, string length **100,000** characters, array length **1,000** elements,
    **20** alerts per action, **20,000** AST nodes, parse nesting depth **100** levels.

  Reaching a limit or timeout discards partial results for that run, keeps the user's input, and
  shows a non-blocking warning identifying the affected action and saying its result is unverified.
- **No unverified passes**: checks skipped due to an unsupported API, syntax error, cap or timeout
  are reported as unverified warnings, never as passed checks.

## Architecture and ownership

```
E:\AI-playground\PDFReader
├─ index.html              UI shell, toolbar, feedback regions, dialog, data-testids   (John)
├─ src/main.js             UI controller: open, navigation, zoom, feedback, save       (John)
├─ src/styles.css          Shell styles: layout, focus, errors/warnings, inline bubbles (John)
├─ vite.config.js          Offline Vite build, loopback-only dev/preview servers        (John)
├─ package.json / package-lock.json   Dependencies and scripts                          (John)
├─ Start-PDFReader.cmd     Windows launcher: install if needed, build, serve, open      (John)
├─ README.md               This document                                                (John)
├─ src/pdf.js              PDF engine: PDF.js rendering, annotation layer, save         (David)
├─ src/pdf-actions.js      AcroForm action/script extraction (data only)               (David)
├─ src/pdf-js-interpreter.js  Allowlisted, bounded PDF JavaScript interpreter          (David)
├─ src/pdf-js-worker.js    Dedicated Web Worker hosting the interpreter                (David)
├─ qa/                     Independent QA fixtures, specs and reports                   (Susan-QA)
└─ docs/                   Product spec and delivery plan                              (Mike-manager)
```

Do not edit files outside your ownership; `src/pdf.js` and its helper modules belong to David-dev,
`qa/` to Susan-QA and `docs/` to Mike-manager.

### Engine contract (`src/pdf.js`)

```js
import { openPdf } from './pdf.js';

const pdf = await openPdf(bytes, container, onChange);
// bytes: Uint8Array or ArrayBuffer of the selected file (read locally)
// container: an existing empty element supplied by the UI
// pdf: { pageCount, currentPage, render(scale, pageNumber?), goToPage(n), save(), destroy(),
//        xfa: { kind: 'none'|'dynamic'|'hybrid', supported, canSave, message?,
//               saveDisabledReason?, divergenceWarnings? } }
```

- **Single current page**: `render(scale, pageNumber?)` renders only the target page (default
  `currentPage`) and replaces the previous page DOM. `goToPage(n)` is async, validates `n` as an
  integer in `1..pageCount`, updates `currentPage`, and renders only page `n` at the last scale.
  Invalid pages throw a normal `Error` and change nothing. After the returned promise resolves the
  container holds exactly one `.pdf-page[data-page-number]` with one
  `canvas[data-testid="pdf-canvas"]` and one layer `[data-testid="annotation-layer"]` (an
  `.xfaLayer` for pure dynamic XFA pages).
- **`onChange(info)`** fires on edits and validation passes with
  `{ dirty, errors: [{ field, message }], warnings: [string], messages: [string], page, pageCount, canSave, saveDisabledReason, xfa }`.
  `field` is `null` for document-level errors. Missing keys are tolerated by the UI.
- **`xfa` status and save gating**: `kind` is `none` for ordinary AcroForm PDFs, `dynamic` for
  pure dynamic XFA, and `hybrid` when XFA data coexists with AcroForm fields. `supported: false`
  (or an `openPdf` rejection with a readable `Error`) means the XFA form cannot be rendered
  meaningfully; the UI clears the document and shows a blocking XFA render error. `canSave: false`
  with `saveDisabledReason` disables **Save copy** and shows the reason; `save()` itself rejects
  with that reason. Hybrid documents populate `divergenceWarnings`, which the UI shows as
  non-blocking notices alongside the **AcroForm view** label. The UI reads these keys from
  `session.xfa` on open and from every `onChange(info)` (info wins when present).
- **`save()`** validates all fields and document actions before producing bytes. Rejections throw a
  normal `Error` with a readable message and an optional `.issues` array of
  `{ field, message }`; otherwise it resolves to a `Uint8Array` from PDF.js `saveDocument()`. The UI
  downloads only bytes returned by a successful `save()`.
- **`destroy()`** terminates the interpreter worker and cleans up DOM and timers.

`src/main.js` calls `openPdf(bytes, stage, onChange)` against a fresh staging element, then
`await pdf.render(initialScale, 1)` on open, `await pdf.render(newScale, pdf.currentPage)` on zoom,
`await pdf.goToPage(n)` for prev/next/page entry, `await pdf.save()` for **Save copy**, and
`pdf.destroy()` when replacing a document. It never reads or rewrites PDF bytes itself and never
changes a field value.

### UI test ids

`data-testid` attributes owned by the UI:

`file-input`, `document-filename`, `page-input`, `page-total`, `prev-page`, `next-page`, `zoom-in`,
`zoom-out`, `zoom-level`, `save-pdf`, `status-message`, `error-message`, `script-message`.

Test ids inside the viewer (`pdf-canvas`, `annotation-layer`) belong to `src/pdf.js`.

## Accessibility

- Semantic landmarks and native `<button>`, `<input>`, `<output>`, `<dialog>` controls with visible
  text or `aria-label` accessible names; logical tab order.
- Visible focus rings on buttons, inputs, links and feedback actions; a **Skip to document** link is
  the first tab stop.
- Live regions: blocking errors use `role="alert"`; warnings and script messages use
  `role="status"` with `aria-live="polite"`; loading, page changes and saved copies are announced
  through a visually hidden polite status region.
- Field-level errors set `aria-invalid` and link the widget to its inline error via
  `aria-describedby`; the summary list names the field and page and offers **Show field**.
- Page changes, zoom, and every toolbar control remain usable at 200% browser zoom (toolbar wraps,
  the viewer scrolls, no horizontal page overflow).
- Unsaved-changes confirmation uses a native modal `<dialog>` (focus is kept inside until a choice
  is made; `Esc` cancels).

## Browser requirements

- Windows 10/11 with a current Chromium-based desktop browser: **Google Chrome or Microsoft Edge**
  (recent versions; the app uses ES modules, module Web Workers, `<dialog>` and `color-mix()` —
  Chrome/Edge 111 or newer recommended).
- JavaScript must be enabled. No browser extension, account, or internet connection is required at
  runtime.
- Node.js 18 or newer is required to install/build/serve the app locally (this workspace was built
  with Node.js 24.13.1 and npm 11.21.1).

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Launcher says Node.js is required | Install Node.js 18+ and run `Start-PDFReader.cmd` again. |
| Launcher reports a build failure | Run `npm install` and then `npm run build` in the project folder and read the error; a missing or incompatible `src/pdf.js` export is reported there. |
| Port 4173 is already in use | Close the other PDFReader/preview window, or run `npm run preview -- --host 127.0.0.1 --port 4174 --strictPort` and open `http://127.0.0.1:4174/`. |
| Browser shows an old version | Stop the launcher, run `npm run build`, and start `Start-PDFReader.cmd` again. |
| A field rejects a value | Read the red blocking error region / inline bubble next to the field, correct the value, and use **Save copy** again. The bad value stays editable until you change it. |
| A script warning appears | The warning names the unsupported API/limit and says what was skipped. It does not block saving for otherwise valid input. You can dismiss it with **Dismiss** or by correcting the field. |
| **Save copy** is disabled on a signed PDF | Saving signed documents is blocked by design so signatures are not invalidated. Open an unsigned copy to fill and save. |
| **Save copy** is disabled on an XFA document | The engine has not proven that edits persist after reopening for that document (or it cannot be saved safely). Read the reason in the non-blocking notice region and status line. Do not expect a download; `Ctrl+S` is ignored while Save is disabled. |
| A hybrid XFA document shows "AcroForm view" | Hybrid documents are shown and saved as their AcroForm fields. XFA-only layout, calculations and data may diverge from the saved copy — review the saved PDF in Acrobat Reader. |
| An XFA PDF shows a blocking render error | The XFA form cannot be rendered by PDF.js 4.10.38 (static XFA, missing `/NeedsRendering`, missing font resources or unsupported XFA features). No pages or fields are shown; open another file. |
| The copy did not appear in Downloads | In Chrome/Edge the native Save As picker chooses the folder — check the filename/location shown in the status line (the file may not be in Downloads). In the fallback dialog path, check the browser's Downloads folder and download shelf. |
| A PDF will not open | Standard AcroForms, supported pure dynamic XFA and hybrid XFA are handled, including encrypted PDFs that open without a password (encrypted pure-XFA forms such as official IRCC forms can also be saved when the persistence preflight passes). Files requiring an actual open password, badly damaged files and unrenderable XFA files are rejected with an explanation. |
| Deployed copy says the PDF engine worker could not be loaded | Make sure the whole new `dist/` was uploaded (`index.html` + every file in `assets/`), then hard-reload. The PDF.js worker is emitted as a plain `.js` file (`assets/pdf.worker.min-*.js`) so hosts without an `.mjs` MIME mapping (e.g. GoDaddy shared hosting) can serve it. Uploading an older build that still references `assets/pdf.worker.min-*.mjs` reproduces this error on such hosts. |

## Deploying the static build

`dist/` is a self-contained static site (relative paths, no CDN, no backend): upload its **contents**
(`index.html` and the `assets/` folder) to any web root or subfolder. `.js`/`.mjs` files must be
served as JavaScript; the current build emits the PDF.js worker as a regular `.js` module worker so
hosts that lack an `.mjs` MIME type (such as GoDaddy shared hosting / older IIS) work without server
configuration. Native **Save copy** / **Print** pickers need HTTPS (or localhost); on plain HTTP the
app falls back to the in-app filename dialog plus browser download. Do not upload the project's
`pdf-files/`, `qa/` or source folders — only the contents of `dist/`.

## Installed versions

Exact versions installed in this workspace (`node_modules`, recorded in `package-lock.json`):

| Package | Version | Role |
| --- | --- | --- |
| `pdfjs-dist` | **4.10.38** | PDF rendering, annotation layer and `saveDocument()` (bundled worker, fonts and CMaps) |
| `pdf-lib` | 1.17.1 | Action/script extraction, XFA datasets helper and static print-PDF assembly |
| `html2canvas` | 1.4.1 | Rasterises the rendered XFA layout with filled values for static print PDFs |
| `vite` | 6.4.6 | Build and loopback dev/preview server |
| `playwright` | 1.66.1 | Development/QA browser automation (devDependency) |

The PDF.js library and its worker are pinned to the same `pdfjs-dist` 4.10.38 version, and the
worker is bundled locally by Vite (`worker.format = 'es'`).

## Verification notes

- `npm run build` must succeed before serving `dist/`.
- Independent release checks (A1–A13) live in `qa/` and are owned by Susan-QA; see `qa/` for the
  current QA instructions and reports. This README does not claim QA results.
- Optional local smoke checks you can do yourself:
  1. Start the launcher with the internet disconnected and open a PDF with form fields on two or
     more pages.
  2. Fill every widget type on page 1, move to page 2, edit there, zoom in twice and out twice,
     return to page 1 and confirm all values are intact and only one radio is selected.
  3. Click **Save copy** immediately after typing; confirm the suggested name differs from the
     source, the downloaded copy reopens with the same values, and the original file is unchanged.
  4. Try a text file renamed to `.pdf`, an empty file, and a truncated PDF; each shows a blocking
     error in `error-message`, leaves no stale page, and another valid file opens afterwards.
  5. Open `qa/fixtures/samples/xfa_filled_unsigned.pdf` (pure dynamic XFA, 7 pages): edit the
     Family Name textarea, the Date of Birth Year field and the Language Preference select, move
     between pages, zoom in/out, save with **Save copy**, and reopen the downloaded copy in a fresh
     tab to confirm the values persisted. Open the signed `xfa_filled_imm1344e.pdf` to confirm it
     renders but **Save copy** is disabled with a visible reason and `Ctrl+S` does not download.
     Open `xfa_issue14315.pdf` to confirm it renders with Save disabled, and `xfa_issue22023.pdf`
     and `xfa_without_dr_fonts.pdf` to confirm each shows a blocking XFA render error in
     `error-message` and never a blank success.
  6. Open `qa/fixtures/samples/hybrid-test.pdf`: confirm the header badge and status say
     **AcroForm view**, the hybrid message and divergence warning appear in `script-message`,
     AcroForm fields remain editable across pages and zoom, and **Save copy** is enabled only when
     the engine allows saving.
