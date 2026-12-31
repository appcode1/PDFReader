# PDF JavaScript support and limits

This document describes the PDF AcroForm JavaScript support actually enforced by
the PDF engine. The implementation lives in:

- `src/pdf-actions.js` - extracts AcroForm `/AA` action scripts (K/F/V/C/Bl),
  `/CO` calculation order, document-level JavaScript (`/Names /JavaScript` name
  tree and `/OpenAction`), and `/TU` user-friendly field names from the PDF bytes
  using pdf-lib.
- `src/pdf-js-interpreter.js` - tokenizer, parser and tree-walking interpreter
  for an allowlisted JavaScript subset, plus the Acrobat `AF*` helper functions.
- `src/pdf-js-worker.js` - dedicated module Web Worker that hosts the interpreter.
- `src/pdf.js` - PDF.js rendering, field lifecycle, validation, recalculation,
  formatting, `annotationStorage` persistence and `onChange` reporting.

PDF code is treated as data. It is never executed with `eval`, `Function`,
script tags or in the page's JavaScript context.

## Isolation guarantees

- Scripts run in a separate module Web Worker (`src/pdf-js-worker.js`). The main
  page never evaluates PDF code.
- The worker clears and makes non-writable the ambient network/storage/DOM
  entry points before processing messages: `fetch`, `XMLHttpRequest`,
  `WebSocket`, `EventSource`, `importScripts`, `indexedDB`, `caches`,
  `WebAssembly`, `Worker`, `SharedWorker`, `BroadcastChannel`, `localStorage`,
  `sessionStorage`, `document`, `window`.
- The interpreter is its own tokenizer + recursive-descent parser + AST
  evaluator. It does not call `eval`, the `Function` constructor, or any dynamic
  code generator. Regular-expression literals are compiled once at parse time
  from static literal text with the native `RegExp` constructor; scripts cannot
  construct regular expressions from strings (`new RegExp(...)` is unsupported).
- Scripts only see interpreter values: primitives, plain arrays, plain event
  objects, an `app` namespace with `alert`, `Math`, `Date` (via
  `new Date(...)`/`Date.now`/`Date.parse`), a document object (`this`) with
  `getField(name)` returning a field object with `.value`, and the allowlisted
  built-ins listed below. No host objects, DOM nodes, prototypes, or network
  APIs are reachable. Access to `__proto__`, `prototype`, `constructor`,
  `caller`, `callee` and `arguments` is rejected as unsupported.
- Unknown identifiers, unknown properties/methods and unsupported syntax raise an
  "unsupported" result; they never fall through as a silent success.
- The main thread enforces the wall-clock timeout and terminates the worker on
  timeout. `destroy()` also terminates the worker.
- Stale results are discarded: each field commit carries a revision/token, each
  render carries a generation counter, and `save()` aborts if any edit occurs
  while it is validating. Worker replies that arrive after the field changed,
  the document changed, or the session was destroyed are ignored.

## Enforced numeric limits

| Limit | Value | Scope and counting rule |
| --- | --- | --- |
| Wall-clock timeout | **1000 ms** | One timer per worker request, started by the main thread when the request is posted. An `init` request (all document scripts) gets its own 1000 ms; every action (`keystroke`, `validate`, `format`, `calculate`, `blur`) gets 1000 ms. On expiry the worker is terminated immediately; the result is discarded and a warning is reported. A fresh worker is created lazily for the next action and document scripts are re-initialized. |
| Operation/step cap | **100,000 steps** | Per document script (each script resets the counter) and per action invocation (one handler script, including all functions and built-ins it calls). A 100,001st step aborts the script with a limit warning. Counting: one step for every executed statement node and every evaluated expression node in the AST; each call expression charges one extra step at dispatch; each native built-in call charges one further step; and `AFSimple_Calculate` charges one step per field name processed. User-defined function calls charge no extra step beyond the call expression's dispatch step and the statements/expressions executed inside the function body. |
| Script size | **65,536 characters** | Per action script (`K`/`F`/`V`/`C`/`Bl`) and per document script, measured in JavaScript string UTF-16 code units (source text length). A larger action script is skipped with a warning and its result is unverified; a larger document script is skipped with a warning. |
| Total document script size | **262,144 characters** | Sum of the lengths of non-empty document scripts that individually pass the 65,536-character cap (scripts skipped for individual size or emptiness are not added). Once adding a script would exceed the total, that script and all later document scripts are skipped with a warning. |
| Document script count | **64** | At most 64 document-level script entries are processed (each entry counts, including empty or skipped ones); the 65th and later entries are skipped with a warning. |
| Call depth | **64** | Maximum active interpreted function calls. User-defined function calls (`f(...)`) and native built-in functions called by name (`String(...)`, `isNaN(...)`, `AFNumber_Format(...)`, etc.) each add one level; built-in methods invoked on a value (`"x".trim()`, `arr.push(...)`) do not add a depth level. Recursion `f(63)` from `f(n){ if(n<=0) return 0; return f(n-1)+1; }` succeeds (64 active calls); `f(64)` exceeds the limit (65 active calls). |
| String length | **100,000 characters** | Maximum result length of string operations (concatenation, `replace`, `repeat`, `join`, `concat`, `fromCharCode`, field string assignment). A 100,001-character result aborts the action with a limit warning. Source literals are already bounded by the script-size cap. |
| Array length | **1,000 elements** | Array literals, `new Array(...)`, `push`, `concat`, `split` results, array index assignment (`index >= 1000`) and `AFSimple_Calculate` field lists. |
| Alerts per action | **20** | `app.alert` calls per action invocation and per document script. The 21st alert aborts that script with a limit warning. For a field action, that action's pending alerts and result are discarded (unverified); for a document script, its definitions/assignments are rolled back, while alerts already raised by earlier scripts (or earlier in the same script before the failing call) remain reported as document messages. |
| Syntax tree size | **20,000 nodes** | Parsed AST nodes per script; larger scripts are rejected with a limit warning. |
| Parse nesting depth | **100 levels** | Explicitly guarded for nested parenthesized expressions and array literals. If parser recursion exhausts the JavaScript stack on any other deeply nested construct (for example deeply nested blocks), the resulting stack error is converted to a limit result ("Script nesting is too deep."). |

### Step-count examples (deterministic boundary tests)

Measured with the shipped interpreter (`ScriptRuntime.runAction`):

- `var i = 0; while (i < N) { i = i + 1; }` costs `6 + 9*N` steps.
  `N = 11,110` costs 100,000 steps (allowed); `N = 11,111` exceeds the cap.
- `for (var i = 0; i < N; i++) {}` costs `6 + 5*N` steps.
  `N = 19,998` costs 99,996 steps (allowed); `N = 19,999` exceeds the cap.
- `var n = 0; while (true) { n = n + 1; }` aborts at the 100,001st step with
  `Operation limit of 100000 steps exceeded.`
- Script length 65,536 characters parses/runs; 65,537 characters returns a limit
  result (`Script length 65537 exceeds the 65536-character limit.`).
- 20 `app.alert` calls succeed and return 20 messages; 21 calls return a limit
  result (`Alert limit of 20 messages per action exceeded.`).
- Recursion depth 63 succeeds; depth 64 returns
  `Call depth limit of 64 exceeded.`

A single native operation that blocks the worker for longer than 1000 ms (for
example a pathological regular-expression literal) is stopped by the main-thread
wall-clock timer, which terminates the worker. The warning identifies the
affected action and says the result is unverified; the next action starts a
fresh worker.

## Supported JavaScript surface

### Statements and declarations

- `var`, `let`, `const` with simple identifiers (no destructuring)
- `function name(params) { ... }` declarations, including document-level
  functions callable from field handlers (nested calls supported)
- `{ ... }` blocks, `if` / `else`, `while`, `do ... while`,
  `for (init; test; update)`, `break`, `continue`, `return`, `throw`,
  expression statements and empty statements
- Assignment `=`, `+=`, `-=`, `*=`, `/=`, `%=`; prefix/postfix `++`, `--`

### Expressions and operators

- Number, string, boolean, `null`, `undefined`, array literals, regular
  expression literals with flags `i`, `m`, `s`, `u` (static pattern only)
- `this` (document object with `getField(name)`; field objects expose `.value`
  and `.name`, read and write), `event` (`event.value`, `event.rc`,
  `event.willCommit` = `true`, `event.target` field object)
- `+`, `-`, `*`, `/`, `%`, `!`, unary `+`/`-`, `typeof`
- `==`, `!=`, `===`, `!==`, `<`, `<=`, `>`, `>=` with JavaScript semantics
  (strict operators do not coerce; `==` performs primitive coercion)
- `&&`, `||` (short-circuit), `?:`, member access `.`/`[]`, direct calls,
  method calls
- `new Array(...)`, array literals, `new Date(...)` (timestamp or date string),
  `new Error(...)`, `new TypeError(...)`, `new RangeError(...)`,
  `new ReferenceError(...)` (either thrown or handled as a value with `.name`
  and `.message`)
- `throw <expression>` (a thrown value aborts the action and is reported as a
  failed action, see below)

### Built-in functions and methods

- Global functions: `String`, `Number`, `Boolean`, `Array` (including
  `Array.isArray`), `parseInt`, `parseFloat`, `isNaN`, `isFinite`, `Error`,
  `TypeError`, `RangeError`, `ReferenceError`; values `undefined`, `NaN`,
  `Infinity`; `String.fromCharCode`, `Number.isNaN`, `Number.isFinite`
- `Math`: `PI`, `E`, `LN2`, `LN10`, `LOG2E`, `LOG10E`, `SQRT2`, `SQRT1_2`;
  `floor`, `ceil`, `round`, `abs`, `trunc`, `sign`, `sqrt`, `pow`, `log`, `exp`,
  `min`, `max` (`Math.random` is not exposed)
- `Date`: `new Date(timestampOrString)`, `Date.now()`, `Date.parse(str)`;
  methods `getFullYear`, `getMonth`, `getDate`, `getDay`, `getHours`,
  `getMinutes`, `getSeconds`, `getTime`, `valueOf`, `toISOString`
- String properties/methods: `length`, numeric index, `charAt`, `charCodeAt`,
  `indexOf`, `lastIndexOf`, `slice`, `substring`, `substr`, `toUpperCase`,
  `toLowerCase`, `trim`, `concat`, `startsWith`, `endsWith`, `includes`,
  `repeat`, `split`, `replace`, `match`, `search`, `toString`, `valueOf`
- Number methods: `toFixed(digits)` (0-20), `toString(radix)` (2-36),
  `valueOf`
- Array methods: `length`, numeric index, `join`, `indexOf`, `includes`,
  `slice`, `concat`, `push`, `reverse`, `toString`
- RegExp wrapper methods: `test`, `exec`, `toString`; properties `source`,
  `flags`
- `app.alert(messageOrObjectWithCMsgOrMessage)` - captures a script message; it
  does not change `event.rc`
- `this.getField(name)` - reads/writes another field's `.value`; assignments to
  other fields are applied to the document model, `annotationStorage`, DOM and
  subsequent calculations. Assigning to the field currently being validated is
  treated like modifying `event.value` when the action succeeds, and ignored
  when the action rejects.
- Field target: `event.target.name`, `event.target.value`

### Acrobat helper functions

- `AFSimple_Calculate("SUM" | "PRD" | "AVG" | "MIN" | "MAX", fields)` - reads
  the accepted field values (`fields` may be an array or a comma-separated
  string). Empty/non-numeric fields count as 0 for `SUM` and `PRD` and are
  ignored for `AVG`, `MIN` and `MAX`; a result with no numeric inputs is 0.
  Results are rounded to 10 decimal places. The result is stored as the raw
  calculated value; a format handler (for example `AFNumber_Format`) produces
  the display text.
- `AFNumber_Format(nDec, sepStyle, negStyle, currStyle, strCurrency, bCurrencyPrepend)`
  and `AFNumber_Keystroke(...)` - `nDec` 0-10 decimals; `sepStyle`: 0 =
  `1,234.56`, 1 = `1.234,56`, 2 = `1 234,56`, 3 = `1'234.56`; `negStyle`: 0/1/4
  use a leading minus, 2/3 use parentheses; `strCurrency` is prepended when
  `bCurrencyPrepend` is true (default) or appended otherwise. Keystroke accepts
  an optional sign, digits, the locale's group/decimal separators, and at most
  `nDec` decimal digits (currency symbol accepted and stripped); it rejects
  other text with `event.rc = false` and a message.
- `AFPercent_Format(nDec, sepStyle)` and `AFPercent_Keystroke(...)` - percent
  fields store a fraction (`0.25`); format multiplies by 100 and appends `%`
  (`25.00%`). Keystroke validates digits/decimal separator with at most `nDec`
  decimals.
- `AFDate_Format(index)` / `AFDate_Keystroke(index)` - preset date formats:
  0 `m/d/yy`, 1 `m/d/yyyy`, 2 `mm/dd/yy`, 3 `mm/dd/yyyy`, 4 `d-mmm-yy`,
  5 `d-mmm-yyyy`, 6 `mmm-yy`, 7 `mmm d, yyyy`, 8 `mmmm d, yyyy`,
  9 `mmm d, yyyy`, 10 `mmm d, yyyy`. Other indexes are unsupported.
- `AFDate_FormatEx(fmt)` / `AFDate_KeystrokeEx(fmt)` - custom date format using
  tokens `yyyy`, `yy`, `mmmm`, `mmm`, `mm`, `m`, `dd`, `d` and literal
  separators/punctuation. English month names; dates are validated as real
  calendar dates (including leap years), so `02/29/2025` is rejected and
  `02/29/2024` is accepted. Two-digit years map `< 70` to 2000-2069 and
  `>= 70` to 1970-1999. Time tokens (`h`, `M`, `s`, `t`) are unsupported.
- `AFSpecial_Keystroke(mode)` / `AFSpecial_Format(mode)` - mode 0: 5-digit ZIP;
  mode 1: ZIP or ZIP+4 (`12345` / `12345-6789`); mode 2: 10-digit phone number
  with common punctuation (`212-555-0100`); mode 3: 9-digit SSN. Other modes
  are unsupported.
- `AFRange_Validate(bIncludeMin, nMin, bIncludeMax, nMax)` - numeric range
  check; empty values pass (use the Required flag or a custom script for
  required). Non-numeric input and out-of-range values set `event.rc = false`
  with a message.
- `AFMergeChange(event)` - returns `event.value` (or the argument's `.value`);
  `AFMakeNumber(value)` - numeric parse; `AFMakeArrayFromList(string)` -
  comma-separated list to array (trimmed, empties removed).

## Unsupported JavaScript and APIs

The following are rejected with an `unsupported` warning naming the affected
field/action (the action's result is treated as unverified; it is not silently
accepted as a successful check):

- Dynamic code execution / host access: `eval`, `Function`, `fetch`,
  `XMLHttpRequest`, `WebSocket`, `EventSource`, `document`, `window`, `self`,
  `globalThis`, `importScripts`, `localStorage`, `sessionStorage`, `indexedDB`,
  `WebAssembly`, `Worker`, `navigator`, `location`, `require`, `import`,
  `process`, `setTimeout`, `setInterval`, any other undefined identifier or
  property.
- Syntax: template literals, arrow functions, function expressions, object
  literals, `class`, `new` with constructors other than `Array`, `Date` and the
  listed `Error` types, `new RegExp(...)`, `switch`, `try`/`catch`/`finally`,
  `with`, `delete`, `in`, `instanceof`, `void`, spread/rest, destructuring,
  getters/setters, `async`/`await`, generators, `yield`, labeled statements,
  `super`, `extends`, `import`/`export`, comma sequence expressions, bitwise
  operators, `>>>`, `**`, `<<`, `>>`, `??`, optional chaining `?.`.
- Methods/properties outside the allowlists above (for example `Array.sort`,
  `String.padStart`, `String.localeCompare`, `Date` timezone setters,
  `Math.random`, prototype/constructor access).
- Non-JavaScript actions (for example submit-form, reset-form, GoTo, URI) are
  not executed. Field/widget `/AA` entries other than K/F/V/C/Bl that contain
  JavaScript are skipped with a warning naming the field and action. Catalog
  `/AA` entries that contain JavaScript are skipped with a warning. Only
  `/Names /JavaScript` and `/OpenAction` JavaScript run as document-level
  scripts; other action containers (for example page `/AA`, link JavaScript
  actions, or submit/print/reset actions) are not run. Link annotations whose
  URL uses `javascript:`, `data:`, `file:` or another non-allowed scheme are
  neutralized (`href="#"`, default click prevented); only `http:`, `https:`,
  `mailto:` and `tel:` links open in a new tab with `rel="noopener noreferrer
  nofollow"`.

A syntax error, unsupported feature, runtime error or limit stops only that
action. The worker stays alive for the next edit (or is recreated after a
wall-clock timeout). Actions on other fields, other independent checks, and
other fields' edits continue.

## Field lifecycle, validation, display and save behavior

- **Triggers:** text/textarea fields commit on `change` (blur after edit) and on
  `focusout` when an edit is pending; checkboxes, radios, dropdowns and list
  boxes commit on `change`. All widgets are also validated across all pages
  immediately before serialization.
- **Order in one commit/validation:** `keystroke` handler (`K`) -> required flag
  -> `validate` handler (`V`) -> `blur` handler (`Bl`). If the field is accepted:
  all fields with `calculate` handlers (`C`) run in `/CO` order (unlisted
  calculate fields afterwards in document order), followed by `format`
  handlers (`F`) for the changed/calculated fields. Before saving, all fields
  are validated first, then all calculate handlers run in the same order and
  recalculated fields that declare rules are revalidated, then all format
  handlers run.
- **Event object:** `event.value` starts as the field's raw value;
  `event.rc` starts `true`; `event.willCommit` is `true`; `event.target` is the
  field object. A validation is rejected when the script sets `event.rc` to a
  falsy value (for example `false`). A validation that changes `event.value`
  accepts the new value (for example trimming/uppercasing).
- **Rejected values:** the DOM control keeps the typed text, stays editable,
  and receives `aria-invalid="true"` plus the class `pdf-field-invalid`. The
  field's last accepted raw value (and its formatted display) is restored in
  `annotationStorage`, so the rejected text is not persisted into the saved PDF.
  A rejected value is not used by calculations; calculations use the last
  accepted value. Rejected fields are listed in `onChange` `errors` as
  `{ field, message }` (field name) and the message is also placed in
  `messages`.
- **Messages and alerts:** `app.alert(...)` and built-in rejection messages are
  reported through `onChange` `messages`. Alerts emitted before a rejection are
  retained. An alert alone does not reject a value.
- **Unsupported/limit/failure warnings:** reported through `onChange`
  `warnings` as plain strings naming the action kind and field (for example
  `The validate script for field "age" stopped because of the execution limit:
  Operation limit of 100000 steps exceeded. Its result is unverified.`).
  Unsupported syntax/APIs, limit violations and runtime failures are reported
  with the corresponding wording (`an unsupported JavaScript feature`, `the
  execution limit`, or `a script error`). A `throw` value aborts the action with
  a "script error" warning naming the thrown error/message and retains any
  `app.alert` messages raised before the throw; other unsupported/limit/syntax
  failures discard that action's pending alert messages and result. Warnings
  are non-blocking: the value is accepted as unverified and save still succeeds
  if no rule rejected a value. Warnings are tracked per field and replaced the
  next time that field's action runs (so a later clean action clears the
  field's warning); document-level and extraction warnings persist for the
  session. A thrown error or unsupported/limit result is never reported as a
  passed check.
- **Messages are not cleared by another field's late commit:** script messages
  produced by a field's action are tagged with that field. A commit for field B
  that completes later without messages does not clear a rejection alert just
  emitted by field A; a field-sourced message is replaced/cleared only when
  that same field validates again (with new messages or none) or by a
  document-wide validation/save pass. Document-sourced messages (document
  scripts, render-time formatting) are also cleared by the next edit.
- **Raw value vs display:** `annotationStorage` for text fields holds
  `{ value: rawValue, formattedValue: displayValue }`. The PDF copy keeps the
  raw value in `/V` and uses the formatted display text for the generated
  appearance stream, via PDF.js `saveDocument()`. The widget shows the formatted
  display while idle and after page changes/zoom; while the user types, the
  typed text is left untouched. Reopening the copy re-runs format handlers on
  the stored raw values to restore formatted display.
- **Calculations before save:** all calculated fields are recomputed (using the
  current accepted values, including a pending focused edit captured first) and
  written to `annotationStorage` before `saveDocument()`; the raw calculated
  values are persisted in `/V` and formatted displays in the appearance.
- **`save()`:** validates all fields/document actions, including the focused
  pending edit. If any field was rejected it throws a normal `Error` whose
  message lists the field issues and whose `.issues` property is an array of
  `{ field, message }`; no bytes are returned and no download occurs. The
  rejected input stays visible and editable. Unsupported/limit warnings do not
  block save. If validation passes it resolves to a `Uint8Array` from
  `saveDocument()` (or `getData()` when there are no edits), with calculated
  and validated values applied. Serialization failure throws a readable
  `Error`, keeps edits, and returns no bytes.
- **Document-level scripts:** initialized once per worker at open (or lazily on
  first action after a worker restart). Each script is rolled back independently
  if it fails (its functions/variables are unavailable and a warning is added);
  later scripts still run. A failing script does not block opening. Top-level
  field assignments made by document scripts are applied at open.
- **`onChange(info)`:** called after edits, after validation/calculation/format
  commits, after successful save validation, and when render-time format
  actions produce notices. Shape:
  `{ dirty, errors: [{field, message}], warnings: string[], messages: string[], page, pageCount }`.
  `dirty` becomes `false` after a successful `save()`.
