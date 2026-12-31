# Offline PDF reader and form filler

## Product contract

A Windows user starts the app locally and opens it in a desktop browser. After setup, the launcher and all reader features work with the internet disconnected. Serve app assets on loopback only. Bundle PDF.js, its worker, fonts and other runtime assets locally. No accounts, API keys, uploads, telemetry or remote services. Read the selected file in the browser. Never send document bytes or field values to a server, including the local server.

Open one real multipage PDF at a time. Show the filename, current page and total pages. Provide previous, next, direct page entry and zoom controls. Keep the current page on zoom. Disable navigation beyond the first and last pages. Reject invalid page numbers without moving.

Render standard AcroForm widgets through PDF.js. Support text, checkbox, radio group, dropdown and list box controls. Keep one document's field state across page changes and zoom redraws. Capture the current edit even if the user immediately clicks Save. A PDF without fields remains readable.

Save an editable PDF copy through the browser with a distinct suggested name such as report-filled.pdf, and let the user choose the filename and location before the copy is written. In Chrome/Edge use the native Save As picker (showSaveFilePicker) so both filename and folder are chosen and bytes are written through the selected handle; in browsers without that API, use an accessible in-app filename dialog (validating forbidden Windows characters, reserved names, appending .pdf when omitted and rejecting the source name) and then a browser download. Cancelling either flow must save nothing and keep edits plus the unsaved indicator. Never write to the source or silently replace an existing file. Preserve pages, form fields and their values without flattening. The copy must open in Adobe Acrobat Reader on Windows and allow further edits. With the fallback download, a download request alone does not confirm a write to disk. Warn before discarding unsaved changes on document replacement and request the browser's standard leave warning where supported.

Provide a **Print** action (toolbar button and `Ctrl+P`) modelled on Acrobat Reader's print-to-PDF behaviour: it must turn the whole current editable document (all pages, including AcroForm, hybrid and pure/encrypted XFA forms, with all current filled values) into a read-only static PDF with no interactive form fields or XFA data, and save that static PDF through the same native Save As picker / fallback filename dialog (suggesting `<name>-printed.pdf`). AcroForm/hybrid pages are rendered with PDF.js storage-backed print rendering; pure XFA pages render the XFA layout with current values and are rasterised. Printing is an export snapshot: it must work even when editable Save is disabled, must never modify the source file, and must leave the editable document's unsaved/dirty state unchanged. Cancelling the picker/dialog saves nothing. Page count and page sizes must match the source; show progress while preparing and a clear error/retry state on failure.

## Errors and accessibility

- Explain empty, invalid, corrupt or unreadable files in plain language. Allow another selection without restarting. Never show stale pages or fields under a new filename.
- On rendering failure, identify the affected page and offer retry or navigation. On serialization failure, retain edits, offer retry and produce no partial download. Disable Save until a supported document is ready.
- Give toolbar controls accessible names, visible focus and logical tab order. Preserve PDF field labels where provided and supply a meaningful fallback where possible. Announce loading, page changes and errors to assistive technology. Keep controls usable at 200% browser zoom.

## Limits

Standard AcroForms and the XFA cases below are in scope. PDFs encrypted with an empty user password (permission-protected forms that PDF.js can decrypt without a password) are in scope for reading, rendering, navigation and editing. Encrypted pure-XFA forms may be saved through PDF.js's native incremental serializer only when an up-front persistence preflight proves that an edit survives a save/reopen round trip and the saved copy keeps its encryption; otherwise Save is disabled with a clear reason. Encrypted non-XFA/hybrid forms remain read/fill-only with Save disabled. A certification signature whose DocMDP permissions allow form filling (P=2/3) permits saving form-field/XFA edits as an incremental update; signature validity is never assessed or promised. Files that require an actual open password and general digital-signature workflows remain unsupported. Explain the limitation when detected. Prevent saving password-required files and digitally signed documents that do not permit form filling. Scanned pages without widgets are view-only. OCR, arbitrary page editing, arbitrary script execution and submission actions are outside scope.

## Release acceptance

Run on Windows with a recorded browser version and a known three-page or longer fixture containing all five widget types, with fields on at least two pages. Record pass or fail for each check.

| ID | Procedure and required result |
| --- | --- |
| A1 | Disconnect internet before launching. Open, edit and save with zero external requests from the app and no document or field data in loopback requests. No credentials are requested. |
| A2 | Compare first, middle and last pages with fixture references. Page count and content match. Exercise both boundary buttons, direct jumps, 0, nonnumeric input and count plus one. Invalid entries leave the page unchanged. |
| A3 | Type Ada 42, toggle a checkbox on, switch radio selection, change dropdown and list selections. Visit another page, edit there, zoom in twice and out twice, then return. All values match, only one radio is selected and widgets still align with their printed boxes. |
| A4 | Change text again and immediately save. Verify a distinct PDF filename, unchanged source SHA-256 and unchanged page count. Reopen the copy in a fresh browser session and Acrobat Reader. Compare every field to expected values, edit again in Reader, save and reopen to verify persistence. |
| A5 | Open a plain PDF, empty file, non-PDF renamed .pdf, truncated unreadable PDF, encrypted PDF, XFA form and signed PDF. Verify the documented behavior for each, then successfully open a valid fixture. |
| A6 | Simulate page-render and save failures separately. Verify errors, successful retry, retained edits and zero downloads on failed serialization. Cancel replacement with unsaved edits and confirm the original session remains intact. |
| A7 | Using only the keyboard, open, navigate, zoom, change all five fields and save. Check visible focus, accessible names and announcements with Windows Narrator. At 200% browser zoom verify every toolbar action remains reachable. |

## AcroForm validation and calculations

Extract field and document actions through PDF.js. Interpret only allowlisted syntax, document functions and form operations in a terminable worker. Treat PDF code as data. Never use eval or dynamic code generation. Expose no host objects, network, DOM or storage to scripts. Bound input size and operation count, including nested function calls and dependent calculations. Enforce a wall-clock timeout from outside the worker. Discard incomplete results and stale replies after edits or document changes.

Apply required flags and declared rules on blur or change and again across all pages before saving, including the active edit. Support number, range, date, ZIP, phone and email checks, AFNumber_* and AFDate_* keystroke and format helpers, AFSimple_Calculate and custom handlers using event.value, event.rc and app.alert. Keep editable values separate from formatted display. Recalculate dependent fields on accepted changes and before serialization. Persist calculated values in editable form fields.

Keep rejected input visible and editable. Identify the field, announce the reason and show script messages as plain text. For validation, only a failed rule or explicit rejection blocks saving. An alert alone does not reject a value. Clearly warn when an API is unsupported or a limit stops processing, identifying the affected action and any unverified result. Continue independent checks. Never describe skipped checks as passed.

### Additional release checks

Use fixtures with declared rules and known expected results. Record actual input and operation limits and timeout for the candidate.

| ID | Procedure and required result |
| --- | --- |
| A8 | On blur or change reject an empty required field, nonnumeric text, -1 and 101 for range 0 to 100, 02/29/2025, ZIP 1234, phone 123 and email a@. Accept a filled field, 0 and 100, 02/29/2024, 02139, 212-555-0100 and a@example.org respectively. Leave an optional unvalidated field blank without error. |
| A9 | Enter invalid text, zoom and change pages. Save with another field still focused. Expect zero downloads, an announced field error and the original invalid text available for correction. Correct it and immediately save without a separate blur. Expect one copy with the latest edit. |
| A10 | Invoke a document function from a field handler. Verify event.value changes abc to ABC, app.alert displays the fixture message once per invocation and event.rc false blocks download. Repeat with an alert and true return code. Saving succeeds. |
| A11 | Exercise AFNumber_Keystroke and AFNumber_Format with 1234.5 displayed as 1,234.50 and AFDate_Keystroke and AFDate_Format with a valid date in the declared format. Reject malformed commits. Refocus and edit without losing the underlying value. Use AFSimple_Calculate SUM across pages for 2 + 3, then change 3 to 7 and immediately save. Verify 5 then 9 on screen and 9 in the reopened PDF and independent field inspection. |
| A12 | Request unsupported APIs and host, network and DOM access from fixture actions. Verify explicit warnings, zero external requests, no page or storage changes and successful save for otherwise valid input. Confirm an independent required error still blocks saving. Review worker code for allowlisting and absence of dynamic execution. |
| A13 | Test each input and operation cap at its documented boundary and one unit over. Force a timeout with a controlled stalled worker. Verify termination by the configured deadline plus one second, visible warnings, no partial writes and successful validation of the next valid edit. Switch files during processing and verify no prior result appears. |

## XFA milestone

A5 now uses the following outcomes for XFA. Identify pure dynamic XFA and hybrid XFA/AcroForm files. Show meaningful form content or explain which representation cannot be displayed and why. A blank page or a generic placeholder asking the user to open another viewer never counts as a successful render. Identify the active representation on hybrids and warn that values may differ between viewers or edits may affect only one representation.

Support interactive fields on renderable fixtures. Keep edits and dirty state in the document session even when saving is unavailable. Enable Save only for a representation and edit path proven to retain values after reopening an editable copy. Disable it for unverified paths, including edits with uncertain persistence, and explain the limitation before users rely on saving. Existing signature, encryption, offline and script restrictions still apply.

| ID | Procedure and required result |
| --- | --- |
| X1 | Open a pure dynamic fixture and a hybrid fixture with known labels and initial values. Compare each supported view with its reference. Exercise an unsupported or placeholder-only case and verify an explicit explanation, disabled Save, no stale content and successful recovery on the next valid open. |
| X2 | On a supported multipage XFA form edit text and a choice or toggle. Verify dirty state, navigate from page 1 to 2 and back in single-page mode, zoom twice in each direction and confirm exact values, aligned controls and one visible page. Cancel replacement and verify edits remain. |
| X3 | For every enabled save path, edit two fields, download one distinct copy and reopen in a fresh session. Verify both values, continued editability, unchanged source hash and matching stored values by independent inspection. For every unproven path verify a visible reason and zero downloads via button or shortcut. |
| X4 | Load a hybrid with intentionally different XFA and AcroForm values. Check the displayed value against the identified representation and verify a divergence warning before editing and at save time. For any saved copy inspect both representations and record which values changed. |
| X5 | Repeat A1 with both XFA types, including a fixture referencing external resources. Expect zero external requests and no document data sent to loopback. Run A1 through A13 and all 15 existing automated tests without skips or failures, including AcroForm script handling. |
| X6 | Launch and stop the candidate twice. Verify the opened URL serves the frozen build each time and no preview listener from either run remains after shutdown. With the preferred port occupied, verify a clear failure or a verified fresh URL and no connection to stale content. |
