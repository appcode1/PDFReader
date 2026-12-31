/**
 * Builders for the PDF JavaScript fixtures owned by QA.
 *
 * These are real AcroForm PDFs: scripts are embedded in field /AA action
 * dictionaries (K=keystroke, F=format, V=validate, C=calculate), the
 * calculation order is declared in AcroForm /CO, and document-level functions
 * live in the Catalog /Names /JavaScript name tree. Nothing here imports or
 * depends on the application under test.
 *
 * Scripts intentionally use the conservative Acrobat-style subset the app's
 * bounded interpreter supports: var/if/for/while/function, String/Number/
 * array methods, AF* helpers and document functions. They do not use `this`,
 * `throw`, `try/catch`, DOM or host objects. Cross-field calculations use
 * AFSimple_Calculate; value assignment is done through event.value.
 */
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';

const PAGE = { width: 612, height: 792 };
const INK = rgb(0.1, 0.12, 0.16);
const MUTED = rgb(0.35, 0.38, 0.44);
const ACCENT = rgb(0.11, 0.31, 0.72);
const PANEL = rgb(0.93, 0.95, 0.98);
const FIXED_DATE = new Date('2026-01-01T00:00:00.000Z');

function drawPageChrome(page, fontBold, font, title, subtitle, footer) {
  page.drawRectangle({
    x: 0,
    y: PAGE.height - 108,
    width: PAGE.width,
    height: 108,
    color: ACCENT,
  });
  page.drawText('PDFReader QA - scripted fixture', {
    x: 48,
    y: PAGE.height - 48,
    size: 11,
    font,
    color: rgb(1, 1, 1),
  });
  page.drawText(title, {
    x: 48,
    y: PAGE.height - 74,
    size: 20,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(subtitle, {
    x: 48,
    y: PAGE.height - 94,
    size: 10,
    font,
    color: rgb(0.9, 0.94, 1),
  });
  page.drawText(footer, {
    x: 48,
    y: 28,
    size: 9,
    font,
    color: MUTED,
  });
  page.drawLine({
    start: { x: 48, y: 46 },
    end: { x: PAGE.width - 48, y: 46 },
    thickness: 0.75,
    color: rgb(0.8, 0.83, 0.88),
  });
}

export async function createScriptedDocument(title, subject, subtitle, footer) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(title);
  doc.setAuthor('PDFReader QA');
  doc.setSubject(subject);
  doc.setCreator('qa/fixtures/generate.js');
  doc.setProducer('pdf-lib');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);

  const page = doc.addPage([PAGE.width, PAGE.height]);
  drawPageChrome(page, fontBold, font, title, subtitle, footer);
  page.drawRectangle({
    x: 34,
    y: 68,
    width: PAGE.width - 68,
    height: PAGE.height - 108 - 68 - 10,
    color: PANEL,
    borderColor: rgb(0.82, 0.86, 0.92),
    borderWidth: 1,
  });

  return { doc, font, fontBold, page };
}

/** One field's label is drawn above the widget so the PDF is usable in any viewer. */
export function addTextField({
  doc,
  form,
  page,
  font,
  fontBold,
  name,
  label,
  value,
  x,
  y,
  width = 246,
  height = 26,
  required = false,
  readOnly = false,
}) {
  page.drawText(label, {
    x,
    y: y + height + 4,
    size: 9.5,
    font: fontBold,
    color: INK,
  });
  const field = form.createTextField(name);
  field.setText(value);
  if (required) field.enableRequired();
  if (readOnly) field.enableReadOnly();
  field.addToPage(page, {
    x,
    y,
    width,
    height,
    font,
    fontSize: 11,
    borderWidth: 1,
    borderColor: rgb(0.45, 0.5, 0.58),
    backgroundColor: rgb(1, 1, 1),
  });
  return field;
}

export function jsAction(doc, code) {
  const ctx = doc.context;
  return ctx.obj({
    S: PDFName.of('JavaScript'),
    JS: PDFHexString.fromText(code),
  });
}

/**
 * Attach JavaScript actions to a field's /AA dictionary.
 * keys: K (keystroke), F (format), V (validate), C (calculate).
 */
export function attachScripts(doc, field, scripts) {
  const ctx = doc.context;
  const aa = ctx.obj({});
  for (const [key, code] of Object.entries(scripts)) {
    aa.set(PDFName.of(key), jsAction(doc, code));
  }
  field.acroField.dict.set(PDFName.of('AA'), aa);
}

/** Register document-level functions in Catalog /Names /JavaScript. */
function attachDocumentFunctions(doc, name, code) {
  const ctx = doc.context;
  const actionRef = ctx.register(jsAction(doc, code));
  const names = ctx.obj([]);
  names.push(PDFString.of(name));
  names.push(actionRef);
  const nameTree = ctx.obj({ Names: names });
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ JavaScript: nameTree }));
}

/** Declare AcroForm calculation order (/CO) for calculated fields. */
function setCalculationOrder(form, fieldNames) {
  const ctx = form.acroForm.dict.context;
  const order = ctx.obj([]);
  for (const name of fieldNames) {
    order.push(form.getField(name).ref);
  }
  form.acroForm.dict.set(PDFName.of('CO'), order);
}

/** Wrap a validation script so it only judges committed values when the engine signals keystrokes. */
function commitOnly(body) {
  return `if (event.willCommit == false) { return; }\n${body}`;
}

function addNotes(page, font, lines, startY = 190) {
  let y = startY;
  for (const line of lines) {
    page.drawText(line, { x: 48, y, size: 9.5, font, color: INK });
    y -= 15;
  }
}

// ---------------------------------------------------------------------------
// 1. Calculations, formats, custom handlers and document functions
// ---------------------------------------------------------------------------

export const CALC_DOC_FUNCTIONS = `
function qaNormalizePromoCode(v) {
  v = String(v).trim().toUpperCase();
  return v;
}
function qaIsPromoCode(v) {
  v = String(v);
  if (v.length != 6) { return false; }
  if (v.substring(0, 3) != "QA-") { return false; }
  for (var i = 3; i < 6; i++) {
    var c = v.charCodeAt(i);
    if (c < 48 || c > 57) { return false; }
  }
  return true;
}
function qaFormatTag(v) {
  v = String(v).trim().toUpperCase();
  if (v.substring(0, 4) != "TAG-") {
    v = "TAG-" + v;
  }
  return v;
}
`.trim();

const PROMO_VALIDATE = commitOnly(`
var code = qaNormalizePromoCode(event.value);
if (!qaIsPromoCode(code)) {
  app.alert("Promo code must be QA- followed by three digits.");
  event.rc = false;
} else {
  event.value = code;
}
`.trim());

export async function buildScriptedCalculationsPdf() {
  const { doc, font, fontBold, page } = await createScriptedDocument(
    'Scripted fixture - calculations and formats',
    'AFSimple_Calculate, AFNumber_*, AFDate_*, app.alert, value assignment, custom handlers and document functions',
    'Calculations, number/date formats, custom handlers, app.alert and value assignment.',
    'Raw field values live in /V; display formatting is produced by format/calculate handlers.',
  );
  const form = doc.getForm();
  const add = (options) => addTextField({ doc, form, page, font, fontBold, ...options });

  // Column 1: AFNumber_Keystroke / AFSimple_Calculate (PRD and SUM) / AFNumber_Format.
  add({ name: 'qty', label: 'Quantity (qty)', value: '2', x: 48, y: 640 });
  add({ name: 'unitPrice', label: 'Unit price (unitPrice)', value: '12.5', x: 48, y: 574 });
  add({ name: 'lineTotal', label: 'Line total (lineTotal)', value: '25', x: 48, y: 508 });
  add({ name: 'feeA', label: 'Fee A (feeA)', value: '10.5', x: 48, y: 442 });
  add({ name: 'feeB', label: 'Fee B (feeB)', value: '4.5', x: 48, y: 376 });
  add({ name: 'totalFees', label: 'Total fees (totalFees)', value: '15', x: 48, y: 310 });

  // Column 2: formats, custom validate handler, custom format handler.
  add({ name: 'formattedNumber', label: 'Formatted number (formattedNumber)', value: '1250.5', x: 318, y: 640 });
  add({ name: 'eventDate', label: 'Event date (eventDate)', value: '12/31/2026', x: 318, y: 574 });
  add({ name: 'promoCode', label: 'Promo code (promoCode)', value: 'QA-100', x: 318, y: 508 });
  add({ name: 'customTag', label: 'Custom tag (customTag)', value: 'seed', x: 318, y: 442 });

  attachDocumentFunctions(doc, 'qaCalculationFunctions', CALC_DOC_FUNCTIONS);

  attachScripts(doc, form.getField('qty'), {
    K: 'AFNumber_Keystroke(0, 0, 0, 0, "", true)',
  });
  attachScripts(doc, form.getField('unitPrice'), {
    K: 'AFNumber_Keystroke(2, 0, 0, 0, "$", true)',
    F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
  });
  attachScripts(doc, form.getField('lineTotal'), {
    C: 'AFSimple_Calculate("PRD", ["qty", "unitPrice"]);',
    F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
  });
  attachScripts(doc, form.getField('feeA'), {
    K: 'AFNumber_Keystroke(2, 0, 0, 0, "", true)',
  });
  attachScripts(doc, form.getField('feeB'), {
    K: 'AFNumber_Keystroke(2, 0, 0, 0, "", true)',
  });
  attachScripts(doc, form.getField('totalFees'), {
    C: 'AFSimple_Calculate("SUM", ["feeA", "feeB"]);',
    F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
  });
  attachScripts(doc, form.getField('formattedNumber'), {
    K: 'AFNumber_Keystroke(2, 0, 0, 0, "$", true)',
    F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
  });
  attachScripts(doc, form.getField('eventDate'), {
    // Format-only handler: parses 12/31/2026 flexibly and displays "Dec 31, 2026".
    F: 'AFDate_FormatEx("mmm d, yyyy")',
  });
  attachScripts(doc, form.getField('promoCode'), {
    K: PROMO_VALIDATE,
    V: PROMO_VALIDATE,
  });
  attachScripts(doc, form.getField('customTag'), {
    F: 'event.value = qaFormatTag(event.value);',
  });

  setCalculationOrder(form, ['lineTotal', 'totalFees']);

  addNotes(page, font, [
    'Try: qty=3, unitPrice=12.5 -> lineTotal $37.50; feeA=20, feeB=4.5 -> totalFees $24.50.',
    'formattedNumber displays with AFNumber_Format while its raw /V value stays unformatted.',
    'eventDate displays "Dec 31, 2026" via AFDate_FormatEx from raw 12/31/2026.',
    'promoCode accepts only QA-000..QA-999; lowercase qa-200 is normalized and assigned to QA-200.',
    'customTag format handler calls document function qaFormatTag and assigns TAG-<UPPERCASE>.',
  ]);

  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// 2. Keystroke validation (required, number/range, date, ZIP, phone, email)
// ---------------------------------------------------------------------------

export const VALIDATION_DOC_FUNCTIONS = `
function qaDigitsOnly(v, n) {
  v = String(v);
  if (v.length != n) { return false; }
  for (var i = 0; i < n; i++) {
    var c = v.charCodeAt(i);
    if (c < 48 || c > 57) { return false; }
  }
  return true;
}
function qaIsZip(v) {
  return qaDigitsOnly(v, 5);
}
function qaIsPhone(v) {
  v = String(v);
  if (v.length != 12) { return false; }
  if (v.charAt(3) != "-" || v.charAt(7) != "-") { return false; }
  return qaDigitsOnly(v.substring(0, 3) + v.substring(4, 7) + v.substring(8, 12), 10);
}
function qaIsEmail(v) {
  v = String(v);
  var at = v.indexOf("@");
  if (at <= 0) { return false; }
  if (at != v.lastIndexOf("@")) { return false; }
  var dot = v.indexOf(".", at + 2);
  if (dot == -1) { return false; }
  if (dot == v.length - 1) { return false; }
  return true;
}
`.trim();

const REQUIRED_SCRIPT = commitOnly(`
if (String(event.value).length == 0) {
  app.alert("RequiredName is required.");
  event.rc = false;
}
`.trim());

const AGE_SCRIPT = commitOnly(`
var raw = String(event.value);
if (raw.length == 0) { return; }
var n = raw * 1;
if (isNaN(n)) {
  app.alert("Age must be a number.");
  event.rc = false;
  return;
}
if (n < 18 || n > 120) {
  app.alert("Age must be between 18 and 120.");
  event.rc = false;
}
`.trim());

const ZIP_SCRIPT = commitOnly(`
if (!qaIsZip(event.value)) {
  app.alert("ZIP code must be 5 digits.");
  event.rc = false;
}
`.trim());

const PHONE_SCRIPT = commitOnly(`
if (!qaIsPhone(event.value)) {
  app.alert("Phone number must be 10 digits in the form 555-010-1234.");
  event.rc = false;
}
`.trim());

const EMAIL_SCRIPT = commitOnly(`
if (!qaIsEmail(event.value)) {
  app.alert("Email must look like name@example.com.");
  event.rc = false;
}
`.trim());

export async function buildScriptedValidationPdf() {
  const { doc, font, fontBold, page } = await createScriptedDocument(
    'Scripted fixture - validation',
    'Required, number/range, date, ZIP, phone and email keystroke validation with event.rc rejection and app.alert',
    'Keystroke validation: required, number/range, date, ZIP, phone and email.',
    'Invalid entries are rejected with app.alert and event.rc=false; the bad text stays editable for correction.',
  );
  const form = doc.getForm();
  const add = (options) => addTextField({ doc, form, page, font, fontBold, ...options });

  add({ name: 'requiredName', label: 'Required name (requiredName) *', value: 'Ada', x: 48, y: 640, required: true });
  add({ name: 'age', label: 'Age, number 18-120 (age)', value: '30', x: 48, y: 574 });
  add({ name: 'visitDate', label: 'Visit date, MM/DD/YY (visitDate)', value: '12/31/26', x: 48, y: 508 });
  add({ name: 'zip', label: 'ZIP code, 5 digits (zip)', value: '02139', x: 318, y: 640 });
  add({ name: 'phone', label: 'Phone, 555-010-1234 (phone)', value: '555-010-1234', x: 318, y: 574 });
  add({ name: 'email', label: 'Email (email)', value: 'ada@example.com', x: 318, y: 508 });

  attachDocumentFunctions(doc, 'qaValidationFunctions', VALIDATION_DOC_FUNCTIONS);

  for (const [name, script] of [
    ['requiredName', REQUIRED_SCRIPT],
    ['age', AGE_SCRIPT],
    ['zip', ZIP_SCRIPT],
    ['phone', PHONE_SCRIPT],
    ['email', EMAIL_SCRIPT],
  ]) {
    // Keystroke validation (K) plus validate (V) fallback on commit.
    attachScripts(doc, form.getField(name), { K: script, V: script });
  }
  attachScripts(doc, form.getField('visitDate'), {
    // Built-in date keystroke validation, format mm/dd/yy (index 2 in both
    // the Acrobat preset table and the app interpreter's table).
    K: 'AFDate_Keystroke(2)',
  });

  addNotes(page, font, [
    'Bad values (for example age "abc"/"12", visitDate "13/40/26", ZIP "1234", phone "555-12",',
    'email "not-an-email", empty requiredName) must show an alert and stay in the control for editing.',
    'AFDate_Keystroke(2) validates MM/DD/YY using the built-in date keystroke handler.',
  ]);

  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// 3. Forbidden APIs (network, DOM, eval)
// ---------------------------------------------------------------------------

const FORBIDDEN_NET = commitOnly('fetch("https://example.invalid/qa-forbidden");');
const FORBIDDEN_DOM = commitOnly('document.body.setAttribute("data-qa-forbidden-dom", "executed");');
const FORBIDDEN_EVAL = commitOnly(
  'eval(\'this.getField("evalProbeResult").value = "EVAL_EXECUTED";\');',
);

export async function buildScriptedForbiddenPdf() {
  const { doc, font, fontBold, page } = await createScriptedDocument(
    'Scripted fixture - forbidden APIs',
    'Scripts that attempt network (fetch), DOM (document) and eval access; each must be blocked',
    'Forbidden API probes: network fetch, DOM document access and eval.',
    'Each probe must be blocked with an unsupported-API warning; the field stays editable and the side effect never happens.',
  );
  const form = doc.getForm();
  const add = (options) => addTextField({ doc, form, page, font, fontBold, ...options });

  add({ name: 'netProbe', label: 'Network probe - fetch (netProbe)', value: 'safe', x: 48, y: 640 });
  add({ name: 'domProbe', label: 'DOM probe - document (domProbe)', value: 'safe', x: 318, y: 640 });
  add({ name: 'evalProbe', label: 'Eval probe - eval (evalProbe)', value: 'safe', x: 48, y: 574 });
  add({
    name: 'evalProbeResult',
    label: 'Eval side-effect marker (evalProbeResult)',
    value: 'Not executed',
    x: 318,
    y: 574,
  });

  for (const [name, script] of [
    ['netProbe', FORBIDDEN_NET],
    ['domProbe', FORBIDDEN_DOM],
    ['evalProbe', FORBIDDEN_EVAL],
  ]) {
    attachScripts(doc, form.getField(name), { K: script, V: script });
  }

  addNotes(page, font, [
    'netProbe calls fetch("https://example.invalid/qa-forbidden").',
    'domProbe calls document.body.setAttribute("data-qa-forbidden-dom", "executed").',
    'evalProbe calls eval(...) which would change evalProbeResult to EVAL_EXECUTED.',
    'None of these side effects may occur. Editing any probe must leave the value editable.',
  ]);

  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// 4. Timeout fixture
// ---------------------------------------------------------------------------

const TIMEOUT_SCRIPT = `var n = 0;
while (true) {
  n = n + 1;
}`;

export async function buildScriptedTimeoutPdf() {
  const { doc, font, fontBold, page } = await createScriptedDocument(
    'Scripted fixture - runaway script',
    'A validate handler with an unbounded while loop; the interpreter must time out and the app must stay responsive',
    'Runaway script: the validate handler on timeoutInput never terminates on its own.',
    'The app must interrupt the loop, show a timeout/limit warning, keep timeoutInput editable, and remain responsive.',
  );
  const form = doc.getForm();
  const add = (options) => addTextField({ doc, form, page, font, fontBold, ...options });

  add({ name: 'timeoutInput', label: 'Runaway script field (timeoutInput)', value: 'idle', x: 48, y: 640 });
  add({ name: 'afterTimeout', label: 'Responsiveness check field (afterTimeout)', value: 'ready', x: 48, y: 574 });

  attachScripts(doc, form.getField('timeoutInput'), { V: TIMEOUT_SCRIPT });

  addNotes(page, font, [
    'Committing a value in timeoutInput runs: var n = 0; while (true) { n = n + 1; }',
    'Expected: a timeout/limit warning within the interpreter time limit, no frozen UI, value preserved,',
    'and afterTimeout still editable afterwards.',
  ]);

  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// 5. Script failure and recovery
// ---------------------------------------------------------------------------

export const ERROR_DOC_FUNCTIONS = `
function qaStrictCheck(v) {
  v = String(v).trim();
  if (v.substring(0, 10) == "Accepted: ") {
    return v;
  }
  if (v.substring(0, 3) == "ERR") {
    return qaStrictCheckFailed(v);
  }
  return "Accepted: " + v;
}
`.trim();

const STRICT_VALIDATE = commitOnly(`
var result = qaStrictCheck(event.value);
event.value = result;
`.trim());

export async function buildScriptedErrorRecoveryPdf() {
  const { doc, font, fontBold, page } = await createScriptedDocument(
    'Scripted fixture - script failure and recovery',
    'A custom handler calls a document function that fails for values starting with ERR; correcting the value must recover',
    'Script failure recovery: qaStrictCheck fails for values starting with ERR.',
    'A script failure must be surfaced clearly; correcting safeField must run the handler successfully and assign its result.',
  );
  const form = doc.getForm();
  const add = (options) => addTextField({ doc, form, page, font, fontBold, ...options });

  add({ name: 'safeField', label: 'Strict code field (safeField)', value: 'OK-1', x: 48, y: 640 });
  add({ name: 'afterError', label: 'Responsiveness check field (afterError)', value: 'ready', x: 48, y: 574 });

  attachDocumentFunctions(doc, 'qaErrorFunctions', ERROR_DOC_FUNCTIONS);
  attachScripts(doc, form.getField('safeField'), { K: STRICT_VALIDATE, V: STRICT_VALIDATE });

  addNotes(page, font, [
    'Committing values that start with ERR makes qaStrictCheck call an undefined helper and fail.',
    'The failure must be shown in a clear message and safeField must stay editable.',
    'Changing safeField to OK-2 must succeed and assign "Accepted: OK-2" to the field.',
  ]);

  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

export const SCRIPTED_FIXTURE_MANIFEST = {
  'scripted-calculations.pdf': {
    title: 'Calculations, formats, app.alert, value assignment, custom handlers, document functions',
    pages: 1,
    fields: {
      qty: { initial: '2', scripts: { K: 'AFNumber_Keystroke(0, 0, 0, 0, "", true)' } },
      unitPrice: {
        initial: '12.5',
        scripts: {
          K: 'AFNumber_Keystroke(2, 0, 0, 0, "$", true)',
          F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
      },
      lineTotal: {
        initial: '25',
        scripts: {
          C: 'AFSimple_Calculate("PRD", ["qty", "unitPrice"]);',
          F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
      },
      feeA: { initial: '10.5', scripts: { K: 'AFNumber_Keystroke(2, 0, 0, 0, "", true)' } },
      feeB: { initial: '4.5', scripts: { K: 'AFNumber_Keystroke(2, 0, 0, 0, "", true)' } },
      totalFees: {
        initial: '15',
        scripts: {
          C: 'AFSimple_Calculate("SUM", ["feeA", "feeB"]);',
          F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
      },
      formattedNumber: {
        initial: '1250.5',
        scripts: {
          K: 'AFNumber_Keystroke(2, 0, 0, 0, "$", true)',
          F: 'AFNumber_Format(2, 0, 0, 0, "$", true)',
        },
      },
      eventDate: {
        initial: '12/31/2026',
        scripts: { F: 'AFDate_FormatEx("mmm d, yyyy")' },
      },
      promoCode: {
        initial: 'QA-100',
        scripts: {
          K: 'custom qaNormalizePromoCode/qaIsPromoCode handler (app.alert, event.rc=false, event.value assignment)',
          V: 'custom qaNormalizePromoCode/qaIsPromoCode handler',
        },
      },
      customTag: {
        initial: 'seed',
        scripts: { F: 'custom format handler: event.value = qaFormatTag(event.value)' },
      },
    },
    documentFunctions: ['qaNormalizePromoCode', 'qaIsPromoCode', 'qaFormatTag'],
    calculationOrder: ['lineTotal', 'totalFees'],
  },
  'scripted-validation.pdf': {
    title: 'Required, number/range, date, ZIP, phone and email validation',
    pages: 1,
    fields: {
      requiredName: { initial: 'Ada', required: true, scripts: { K: 'required', V: 'required' } },
      age: { initial: '30', scripts: { K: 'number + range 18..120', V: 'number + range 18..120' } },
      visitDate: { initial: '12/31/26', scripts: { K: 'AFDate_Keystroke(2)' } },
      zip: { initial: '02139', scripts: { K: 'qaIsZip', V: 'qaIsZip' } },
      phone: { initial: '555-010-1234', scripts: { K: 'qaIsPhone', V: 'qaIsPhone' } },
      email: { initial: 'ada@example.com', scripts: { K: 'qaIsEmail', V: 'qaIsEmail' } },
    },
    documentFunctions: ['qaDigitsOnly', 'qaIsZip', 'qaIsPhone', 'qaIsEmail'],
  },
  'scripted-forbidden.pdf': {
    title: 'Forbidden API probes: fetch, document, eval',
    pages: 1,
    fields: {
      netProbe: { initial: 'safe', scripts: { K: 'fetch', V: 'fetch' } },
      domProbe: { initial: 'safe', scripts: { K: 'document', V: 'document' } },
      evalProbe: { initial: 'safe', scripts: { K: 'eval', V: 'eval' } },
      evalProbeResult: { initial: 'Not executed', scripts: {} },
    },
  },
  'scripted-timeout.pdf': {
    title: 'Runaway while(true) validate handler',
    pages: 1,
    fields: {
      timeoutInput: { initial: 'idle', scripts: { V: 'while (true) { n = n + 1; }' } },
      afterTimeout: { initial: 'ready', scripts: {} },
    },
  },
  'scripted-errors.pdf': {
    title: 'Custom handler/doc function fails for ERR values; recovery by correction',
    pages: 1,
    fields: {
      safeField: { initial: 'OK-1', scripts: { K: 'qaStrictCheck', V: 'qaStrictCheck' } },
      afterError: { initial: 'ready', scripts: {} },
    },
    documentFunctions: ['qaStrictCheck'],
  },
};
