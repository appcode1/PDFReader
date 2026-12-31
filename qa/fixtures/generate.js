#!/usr/bin/env node
/**
 * QA fixture generator (owned by qa/).
 *
 * Produces, in qa/fixtures/generated/:
 *   - qa-form-fixture.pdf : a real 3-page AcroForm PDF with all five standard
 *     widget types (text, checkbox, radio, dropdown choice, list choice) on
 *     pages 1 and 2, and a field-free page 3.
 *   - invalid-text.pdf    : plain text saved with a .pdf extension (negative test).
 *   - expected.json       : machine-readable description of the fixture and its
 *     initial field values, independent of the application under test.
 *
 * The PDF layout, field names, initial values and negative file are defined
 * here only; the application's code is never imported.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFArray,
  PDFDocument,
  PDFCheckBox,
  PDFDict,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFTextField,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import {
  SCRIPTED_FIXTURE_MANIFEST,
  buildScriptedCalculationsPdf,
  buildScriptedErrorRecoveryPdf,
  buildScriptedForbiddenPdf,
  buildScriptedTimeoutPdf,
  buildScriptedValidationPdf,
} from './scripted-fixtures.js';
import { BOUNDARY_BUILDERS, BOUNDARY_FIXTURE_MANIFEST } from './boundary-fixtures.js';
import { XFA_BUILDERS, XFA_FIXTURE_MANIFEST, verifyXfaFixture } from './xfa-fixtures.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const OUTPUT_DIR = path.join(__dirname, 'generated');
export const FIXTURE_FILENAME = 'qa-form-fixture.pdf';
export const INVALID_FILENAME = 'invalid-text.pdf';
export const EXPECTED_FILENAME = 'expected.json';

export const SCRIPTED_BUILDERS = {
  'scripted-calculations.pdf': buildScriptedCalculationsPdf,
  'scripted-validation.pdf': buildScriptedValidationPdf,
  'scripted-forbidden.pdf': buildScriptedForbiddenPdf,
  'scripted-timeout.pdf': buildScriptedTimeoutPdf,
  'scripted-errors.pdf': buildScriptedErrorRecoveryPdf,
};

const PAGE = { width: 612, height: 792 }; // US Letter, portrait
const INK = rgb(0.1, 0.12, 0.16);
const MUTED = rgb(0.35, 0.38, 0.44);
const ACCENT = rgb(0.11, 0.31, 0.72);
const PANEL = rgb(0.93, 0.95, 0.98);

/** Edits the browser tests will apply; recorded here only as documentation. */
const FIXTURE_DESCRIPTION = {
  fixture: FIXTURE_FILENAME,
  invalidFixture: INVALID_FILENAME,
  pageCount: 3,
  pageSize: PAGE,
  note: 'Generated independently with pdf-lib. Initial values below describe the PDF before any app edits.',
  fields: [
    {
      name: 'fullName',
      type: 'text',
      page: 1,
      label: 'Full name',
      initialValue: 'Ada Lovelace',
    },
    {
      name: 'subscribe',
      type: 'checkbox',
      page: 1,
      label: 'Subscribe to updates',
      initialValue: false,
    },
    {
      name: 'contactMethod',
      type: 'radio',
      page: 1,
      label: 'Preferred contact method',
      options: ['Email', 'Phone', 'Post'],
      initialValue: 'Phone',
    },
    {
      name: 'country',
      type: 'dropdown',
      page: 1,
      label: 'Country',
      options: ['United Kingdom', 'United States', 'Canada', 'Germany'],
      initialValue: 'United Kingdom',
    },
    {
      name: 'interests',
      type: 'list',
      page: 1,
      label: 'Interests',
      options: ['Mathematics', 'Computing', 'Literature', 'Physics'],
      multiple: true,
      initialValue: ['Mathematics'],
    },
    {
      name: 'referenceCode',
      type: 'text',
      page: 2,
      label: 'Reference code',
      initialValue: 'REF-000',
    },
    {
      name: 'newsletter',
      type: 'checkbox',
      page: 2,
      label: 'Newsletter',
      initialValue: true,
    },
  ],
  negativeFixtures: [
    {
      file: INVALID_FILENAME,
      kind: 'plain-text-renamed-to-pdf',
      description: 'UTF-8 plain text with a .pdf extension; does not start with %PDF-.',
    },
  ],
};

function drawHeader(page, fontBold, font, pageNumber, title, subtitle) {
  page.drawRectangle({
    x: 0,
    y: PAGE.height - 108,
    width: PAGE.width,
    height: 108,
    color: ACCENT,
  });
  page.drawText('PDFReader QA fixture', {
    x: 54,
    y: PAGE.height - 48,
    size: 11,
    font,
    color: rgb(1, 1, 1),
  });
  page.drawText(title, {
    x: 54,
    y: PAGE.height - 74,
    size: 22,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(subtitle, {
    x: 54,
    y: PAGE.height - 94,
    size: 11,
    font,
    color: rgb(0.9, 0.94, 1),
  });
  page.drawText(`Page ${pageNumber} of 3`, {
    x: PAGE.width - 54 - fontBold.widthOfTextAtSize(`Page ${pageNumber} of 3`, 11),
    y: 30,
    size: 11,
    font: fontBold,
    color: MUTED,
  });
  page.drawLine({
    start: { x: 54, y: 48 },
    end: { x: PAGE.width - 54, y: 48 },
    thickness: 0.75,
    color: rgb(0.8, 0.83, 0.88),
  });
}

function drawLabel(page, fontBold, text, x, y) {
  page.drawText(text, { x, y, size: 11, font: fontBold, color: INK });
}

function drawPanel(page, x, y, width, height) {
  page.drawRectangle({
    x,
    y,
    width,
    height,
    color: PANEL,
    borderColor: rgb(0.82, 0.86, 0.92),
    borderWidth: 1,
  });
}

async function buildFormFixture() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const created = new Date('2026-01-01T00:00:00.000Z');
  doc.setTitle('PDFReader QA multipage AcroForm fixture');
  doc.setAuthor('PDFReader QA');
  doc.setSubject('Three-page fixture with text, checkbox, radio, dropdown and list box fields');
  doc.setCreator('qa/fixtures/generate.js');
  doc.setProducer('pdf-lib');
  doc.setCreationDate(created);
  doc.setModificationDate(created);

  const page1 = doc.addPage([PAGE.width, PAGE.height]);
  const page2 = doc.addPage([PAGE.width, PAGE.height]);
  const page3 = doc.addPage([PAGE.width, PAGE.height]);

  const form = doc.getForm();

  // ---------------------------------------------------------------- Page 1
  drawHeader(
    page1,
    fontBold,
    font,
    1,
    'Form fields - Page 1',
    'All five standard AcroForm field types on one page.',
  );

  drawPanel(page1, 42, 176, 528, 548);

  // 1. Text field
  drawLabel(page1, fontBold, 'Full name', 60, 684);
  const fullName = form.createTextField('fullName');
  fullName.setText('Ada Lovelace');
  fullName.addToPage(page1, {
    x: 60,
    y: 648,
    width: 300,
    height: 28,
    font,
    fontSize: 12,
    borderWidth: 1,
    borderColor: rgb(0.45, 0.5, 0.58),
    backgroundColor: rgb(1, 1, 1),
  });

  // 2. Checkbox (initially unchecked)
  const subscribe = form.createCheckBox('subscribe');
  subscribe.addToPage(page1, {
    x: 60,
    y: 602,
    width: 18,
    height: 18,
    borderWidth: 1,
    borderColor: rgb(0.3, 0.34, 0.42),
    backgroundColor: rgb(1, 1, 1),
  });
  drawLabel(page1, fontBold, 'Subscribe to updates', 90, 606);
  page1.drawText('(checkbox - initially unchecked)', {
    x: 240,
    y: 606,
    size: 9,
    font,
    color: MUTED,
  });

  // 3. Radio group
  drawLabel(page1, fontBold, 'Preferred contact method (radio group)', 60, 558);
  const contactMethod = form.createRadioGroup('contactMethod');
  const radioOptions = [
    { value: 'Email', label: 'Email', y: 520 },
    { value: 'Phone', label: 'Phone', y: 490 },
    { value: 'Post', label: 'Post', y: 460 },
  ];
  for (const option of radioOptions) {
    contactMethod.addOptionToPage(option.value, page1, {
      x: 60,
      y: option.y,
      width: 16,
      height: 16,
      borderWidth: 1,
      borderColor: rgb(0.3, 0.34, 0.42),
      backgroundColor: rgb(1, 1, 1),
    });
    drawLabel(page1, font, option.label, 90, option.y + 3);
  }
  contactMethod.select('Phone');
  page1.drawText('Initially selected: Phone', { x: 240, y: 495, size: 9, font, color: MUTED });

  // 4. Dropdown choice
  drawLabel(page1, fontBold, 'Country (dropdown)', 60, 410);
  const country = form.createDropdown('country');
  country.addOptions(['United Kingdom', 'United States', 'Canada', 'Germany']);
  country.select('United Kingdom');
  country.addToPage(page1, {
    x: 60,
    y: 374,
    width: 300,
    height: 28,
    font,
    fontSize: 12,
    borderWidth: 1,
    borderColor: rgb(0.45, 0.5, 0.58),
    backgroundColor: rgb(1, 1, 1),
  });

  // 5. List box choice (multi-select)
  drawLabel(page1, fontBold, 'Interests (list box, select one or more)', 60, 336);
  const interests = form.createOptionList('interests');
  interests.addOptions(['Mathematics', 'Computing', 'Literature', 'Physics']);
  interests.enableMultiselect();
  interests.select('Mathematics');
  interests.addToPage(page1, {
    x: 60,
    y: 238,
    width: 300,
    height: 84,
    font,
    fontSize: 12,
    borderWidth: 1,
    borderColor: rgb(0.45, 0.5, 0.58),
    backgroundColor: rgb(1, 1, 1),
  });

  page1.drawText('All edits stay in this browser; nothing is uploaded.', {
    x: 60,
    y: 196,
    size: 9,
    font,
    color: MUTED,
  });

  // ---------------------------------------------------------------- Page 2
  drawHeader(
    page2,
    fontBold,
    font,
    2,
    'Form fields - Page 2',
    'A second page with additional fields so state must survive page changes.',
  );

  drawPanel(page2, 42, 500, 528, 224);

  drawLabel(page2, fontBold, 'Reference code', 60, 684);
  const referenceCode = form.createTextField('referenceCode');
  referenceCode.setText('REF-000');
  referenceCode.addToPage(page2, {
    x: 60,
    y: 648,
    width: 300,
    height: 28,
    font,
    fontSize: 12,
    borderWidth: 1,
    borderColor: rgb(0.45, 0.5, 0.58),
    backgroundColor: rgb(1, 1, 1),
  });

  const newsletter = form.createCheckBox('newsletter');
  newsletter.addToPage(page2, {
    x: 60,
    y: 602,
    width: 18,
    height: 18,
    borderWidth: 1,
    borderColor: rgb(0.3, 0.34, 0.42),
    backgroundColor: rgb(1, 1, 1),
  });
  newsletter.check();
  drawLabel(page2, fontBold, 'Newsletter', 90, 606);
  page2.drawText('(checkbox - initially checked)', {
    x: 190,
    y: 606,
    size: 9,
    font,
    color: MUTED,
  });

  const paragraph = [
    'This page proves that field values entered on page 1 are kept when the',
    'reader navigates to page 2 and back. Edit the reference code and the',
    'newsletter checkbox here, then return to page 1: every value must still',
    'match. The saved copy must keep these fields editable, not flattened.',
  ];
  let py = 430;
  for (const line of paragraph) {
    page2.drawText(line, { x: 60, y: py, size: 12, font, color: INK });
    py -= 20;
  }
  page2.drawRectangle({
    x: 60,
    y: 250,
    width: 492,
    height: 76,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.82, 0.86, 0.92),
    borderWidth: 1,
  });
  page2.drawText('Field-bearing pages: 1 and 2. Field-free page: 3.', {
    x: 78,
    y: 286,
    size: 11,
    font: fontBold,
    color: ACCENT,
  });

  // ---------------------------------------------------------------- Page 3
  drawHeader(
    page3,
    fontBold,
    font,
    3,
    'Reference page - no fields',
    'This page intentionally contains no widgets; it is used to verify page count and navigation.',
  );

  drawPanel(page3, 42, 380, 528, 300);
  page3.drawText('Page 3 summary', {
    x: 60,
    y: 644,
    size: 16,
    font: fontBold,
    color: INK,
  });
  const summary = [
    'This is the last page of the three-page QA fixture.',
    'It has no form fields. Navigating here must not discard edits made',
    'on pages 1 and 2. Zooming and returning to an earlier page must show',
    'the same widget values and still render this page cleanly.',
  ];
  let sy = 608;
  for (const line of summary) {
    page3.drawText(line, { x: 60, y: sy, size: 12, font, color: INK });
    sy -= 20;
  }
  // A few solid markers give the renderer real geometry on every part of the page.
  const swatches = [
    { color: rgb(0.11, 0.31, 0.72), label: 'Blue' },
    { color: rgb(0.86, 0.33, 0.24), label: 'Red' },
    { color: rgb(0.16, 0.55, 0.36), label: 'Green' },
  ];
  swatches.forEach((swatch, index) => {
    const x = 60 + index * 164;
    page3.drawRectangle({
      x,
      y: 420,
      width: 144,
      height: 72,
      color: swatch.color,
    });
    page3.drawText(swatch.label, {
      x: x + 8,
      y: 432,
      size: 11,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
  });

  // Build appearances once for every widget so the source PDF renders with
  // values in any conforming viewer as well.
  form.updateFieldAppearances(font);

  const bytes = await doc.save({ useObjectStreams: false });
  return Buffer.from(bytes);
}

async function buildInvalidFixture() {
  const text = [
    'This is a plain-text file that was renamed with a .pdf extension.',
    'It is intentionally NOT a PDF document and does not begin with %PDF-.',
    'It exists only for negative testing of the reader.',
    '',
  ].join('\n');
  return Buffer.from(text, 'utf8');
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Independently reload the generated PDF with pdf-lib and check every expectation. */
async function verifyGeneratedFixture(pdfBytes) {
  const doc = await PDFDocument.load(pdfBytes);
  const problems = [];
  if (doc.getPageCount() !== 3) {
    problems.push(`expected 3 pages, found ${doc.getPageCount()}`);
  }
  const form = doc.getForm();
  if (form.hasXFA()) problems.push('fixture must not contain XFA');
  const names = form.getFields().map((field) => field.getName());
  const expectedNames = FIXTURE_DESCRIPTION.fields.map((field) => field.name);
  if (JSON.stringify(names) !== JSON.stringify(expectedNames)) {
    problems.push(`field names differ: ${JSON.stringify(names)}`);
  }

  const textField = (name) => {
    const field = form.getField(name);
    if (!(field instanceof PDFTextField)) problems.push(`${name} is not a text field`);
    return field;
  };
  const checkBox = (name) => {
    const field = form.getField(name);
    if (!(field instanceof PDFCheckBox)) problems.push(`${name} is not a checkbox`);
    return field;
  };
  const radioGroup = (name) => {
    const field = form.getField(name);
    if (!(field instanceof PDFRadioGroup)) problems.push(`${name} is not a radio group`);
    return field;
  };
  const dropdown = (name) => {
    const field = form.getField(name);
    if (!(field instanceof PDFDropdown)) problems.push(`${name} is not a dropdown`);
    return field;
  };
  const optionList = (name) => {
    const field = form.getField(name);
    if (!(field instanceof PDFOptionList)) problems.push(`${name} is not an option list`);
    return field;
  };

  if (textField('fullName')?.getText() !== 'Ada Lovelace') problems.push('fullName initial value');
  if (checkBox('subscribe')?.isChecked() !== false) problems.push('subscribe initial value');
  if (radioGroup('contactMethod')?.getSelected() !== 'Phone') problems.push('contactMethod initial value');
  if (dropdown('country')?.getSelected()[0] !== 'United Kingdom') problems.push('country initial value');
  if (JSON.stringify(optionList('interests')?.getSelected()) !== JSON.stringify(['Mathematics'])) {
    problems.push('interests initial value');
  }
  if (optionList('interests')?.isMultiselect() !== true) problems.push('interests must be multi-select');
  if (textField('referenceCode')?.getText() !== 'REF-000') problems.push('referenceCode initial value');
  if (checkBox('newsletter')?.isChecked() !== true) problems.push('newsletter initial value');

  // Every widget must have a usable normal appearance already in the source,
  // so a viewer that shows appearances (or an app that preserves them) has
  // something real to display.
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets();
    if (widgets.length === 0) {
      problems.push(`${field.getName()} has no widget`);
      continue;
    }
    for (const widget of widgets) {
      const normal = widget.getAppearances()?.normal;
      if (!normal) problems.push(`${field.getName()} widget has no /AP /N appearance`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`Generated fixture failed self-check:\n - ${problems.join('\n - ')}`);
  }
}

async function verifyScriptedFixture(name, pdfBytes, manifestTable = SCRIPTED_FIXTURE_MANIFEST) {
  const manifest = manifestTable[name];
  const doc = await PDFDocument.load(pdfBytes);
  const form = doc.getForm();
  const problems = [];
  if (doc.getPageCount() !== manifest.pages) {
    problems.push(`expected ${manifest.pages} page(s), found ${doc.getPageCount()}`);
  }
  const names = form.getFields().map((field) => field.getName());
  const expectedNames = Object.keys(manifest.fields);
  if (JSON.stringify(names) !== JSON.stringify(expectedNames)) {
    problems.push(`field names differ: ${JSON.stringify(names)}`);
  }
  for (const [fieldName, spec] of Object.entries(manifest.fields)) {
    const field = form.getFieldMaybe(fieldName);
    if (!field) {
      problems.push(`missing field ${fieldName}`);
      continue;
    }
    if (!(field instanceof PDFTextField)) problems.push(`${fieldName} is not a text field`);
    else if (field.getText() !== spec.initial) {
      problems.push(`${fieldName} initial value is ${JSON.stringify(field.getText())}, expected ${JSON.stringify(spec.initial)}`);
    }
    const scriptKeys = Object.keys(spec.scripts).filter((key) => ['K', 'F', 'V', 'C'].includes(key));
    if (scriptKeys.length > 0) {
      const aa = field.acroField.dict.lookupMaybe(PDFName.of('AA'), PDFDict);
      if (!aa) {
        problems.push(`${fieldName} is missing its /AA action dictionary`);
      } else {
        for (const key of scriptKeys) {
          if (!aa.has(PDFName.of(key))) {
            problems.push(`${fieldName} is missing /AA /${key}`);
            continue;
          }
          const action = aa.lookup(PDFName.of(key));
          if (!(action instanceof PDFDict) || action.get(PDFName.of('S'))?.decodeText() !== 'JavaScript') {
            problems.push(`${fieldName} /AA /${key} is not a JavaScript action`);
          }
        }
      }
    }
  }
  if (manifest.documentFunctions?.length) {
    const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    const jsTree = names?.lookupMaybe(PDFName.of('JavaScript'), PDFDict);
    if (!jsTree) problems.push('missing catalog /Names /JavaScript document function tree');
  }
  if (manifest.calculationOrder) {
    const co = form.acroForm.dict.lookupMaybe(PDFName.of('CO'), PDFArray);
    if (!co || co.size() !== manifest.calculationOrder.length) {
      problems.push(`/CO calculation order should list ${manifest.calculationOrder.length} fields`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Scripted fixture ${name} failed self-check:\n - ${problems.join('\n - ')}`);
  }
}

export async function generateFixtures() {
  await mkdir(OUTPUT_DIR, { recursive: true });

  const pdfBytes = await buildFormFixture();
  await verifyGeneratedFixture(pdfBytes);

  const invalidBytes = await buildInvalidFixture();

  const hashes = {
    [FIXTURE_FILENAME]: sha256(pdfBytes),
    [INVALID_FILENAME]: sha256(invalidBytes),
  };
  const scriptedPaths = [];
  for (const [name, builder] of Object.entries(SCRIPTED_BUILDERS)) {
    const bytes = await builder();
    await verifyScriptedFixture(name, bytes);
    const filePath = path.join(OUTPUT_DIR, name);
    await writeFile(filePath, bytes);
    hashes[name] = sha256(bytes);
    scriptedPaths.push({ name, filePath, sha256: hashes[name] });
  }

  const boundaryPaths = [];
  for (const [name, builder] of Object.entries(BOUNDARY_BUILDERS)) {
    const bytes = await builder();
    await verifyScriptedFixture(name, bytes, BOUNDARY_FIXTURE_MANIFEST);
    const filePath = path.join(OUTPUT_DIR, name);
    await writeFile(filePath, bytes);
    hashes[name] = sha256(bytes);
    boundaryPaths.push({ name, filePath, sha256: hashes[name] });
  }

  const xfaPaths = [];
  for (const [name, builder] of Object.entries(XFA_BUILDERS)) {
    const bytes = await builder();
    await verifyXfaFixture(name, bytes);
    const filePath = path.join(OUTPUT_DIR, name);
    await writeFile(filePath, bytes);
    hashes[name] = sha256(bytes);
    xfaPaths.push({ name, filePath, sha256: hashes[name] });
  }

  const expected = {
    ...FIXTURE_DESCRIPTION,
    scriptedFixtures: SCRIPTED_FIXTURE_MANIFEST,
    boundaryFixtures: BOUNDARY_FIXTURE_MANIFEST,
    xfaFixtures: XFA_FIXTURE_MANIFEST,
    generatedAt: 'deterministic build; timestamps are not part of the contract',
    hashes,
  };

  const fixturePath = path.join(OUTPUT_DIR, FIXTURE_FILENAME);
  const invalidPath = path.join(OUTPUT_DIR, INVALID_FILENAME);
  const expectedPath = path.join(OUTPUT_DIR, EXPECTED_FILENAME);

  await writeFile(fixturePath, pdfBytes);
  await writeFile(invalidPath, invalidBytes);
  await writeFile(expectedPath, `${JSON.stringify(expected, null, 2)}\n`, 'utf8');

  return {
    fixturePath,
    invalidPath,
    expectedPath,
    fixtureSha256: hashes[FIXTURE_FILENAME],
    invalidSha256: hashes[INVALID_FILENAME],
    scriptedPaths,
    boundaryPaths,
    xfaPaths,
  };
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (invokedDirectly) {
  generateFixtures()
    .then((result) => {
      console.log(`[qa fixtures] wrote ${path.relative(process.cwd(), result.fixturePath)} (sha256 ${result.fixtureSha256})`);
      console.log(`[qa fixtures] wrote ${path.relative(process.cwd(), result.invalidPath)} (sha256 ${result.invalidSha256})`);
      for (const scripted of [...result.scriptedPaths, ...result.boundaryPaths, ...result.xfaPaths]) {
        console.log(`[qa fixtures] wrote ${path.relative(process.cwd(), scripted.filePath)} (sha256 ${scripted.sha256})`);
      }
      console.log(`[qa fixtures] wrote ${path.relative(process.cwd(), result.expectedPath)}`);
    })
    .catch((error) => {
      console.error('[qa fixtures] generation failed:', error);
      process.exitCode = 1;
    });
}
