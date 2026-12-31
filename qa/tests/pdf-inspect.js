/**
 * Node-side PDF inspection used by the browser tests.
 *
 * Two independent readers are used:
 *  - pdf-lib: field types, field values, editability and appearance streams (/AP).
 *  - PDF.js (legacy Node build): what the renderer itself sees on each page
 *    (widget types, values, options and which radio button is checked).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect } from 'playwright/test';
import {
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFRawStream,
  PDFTextField,
  decodePDFRawStream,
} from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { FIELD_LAYOUT, PAGE_COUNT, RADIO_OPTIONS } from './expected-values.js';

export function toBuffer(source) {
  return Buffer.isBuffer(source) ? source : Buffer.from(source);
}

export function sha256(source) {
  const bytes = typeof source === 'string' ? readFileSync(source) : toBuffer(source);
  return createHash('sha256').update(bytes).digest('hex');
}

function streamToText(stream) {
  try {
    let bytes;
    if (stream instanceof PDFRawStream) {
      bytes = decodePDFRawStream(stream).decode();
    } else if (stream && typeof stream.getContents === 'function') {
      bytes = stream.getContents();
    } else if (stream && stream.contents) {
      bytes = stream.contents;
    } else {
      return '';
    }
    return Buffer.from(bytes).toString('latin1');
  } catch {
    return '';
  }
}

function describeNormalAppearance(normal) {
  if (!normal) return null;
  if (normal instanceof PDFDict) {
    const states = {};
    for (const key of normal.keys()) {
      const stateName = key.decodeText();
      states[stateName] = streamToText(normal.lookup(key));
    }
    return { kind: 'states', states };
  }
  return { kind: 'stream', text: streamToText(normal) };
}

/** Extract a plain, serialisable summary of a form PDF with pdf-lib. */
export async function inspectWithPdfLib(source) {
  const bytes = toBuffer(source);
  const doc = await PDFDocument.load(bytes);
  const form = doc.getForm();
  const fields = {};

  for (const field of form.getFields()) {
    const name = field.getName();
    const widgets = field.acroField.getWidgets().map((widget) => {
      let appearanceState = null;
      try {
        appearanceState = widget.getAppearanceState()?.decodeText() ?? null;
      } catch {
        appearanceState = null;
      }
      return {
        appearanceState,
        normal: describeNormalAppearance(widget.getAppearances()?.normal),
      };
    });

    let type = 'other';
    let value = null;
    if (field instanceof PDFTextField) {
      type = 'text';
      value = field.getText() ?? null;
    } else if (field instanceof PDFCheckBox) {
      type = 'checkbox';
      value = field.isChecked();
    } else if (field instanceof PDFRadioGroup) {
      type = 'radio';
      value = field.getSelected() ?? null;
    } else if (field instanceof PDFDropdown) {
      type = 'dropdown';
      value = [...field.getSelected()];
    } else if (field instanceof PDFOptionList) {
      type = 'list';
      value = [...field.getSelected()];
    }

    fields[name] = {
      type,
      value,
      readOnly: field.isReadOnly(),
      widgets,
    };
  }

  return {
    pageCount: doc.getPageCount(),
    hasXFA: form.hasXFA(),
    fieldNames: Object.keys(fields),
    fields,
  };
}

/** Extract what PDF.js sees for each page's widget annotations. */
export async function inspectWithPdfJs(source) {
  const bytes = toBuffer(source);
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    useSystemFonts: false,
  });
  const pdf = await loadingTask.promise;
  try {
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const annotations = await page.getAnnotations();
      const widgets = annotations
        .filter((annotation) => annotation.subtype === 'Widget')
        .map((widget) => ({
          fieldName: widget.fieldName,
          fieldType: widget.fieldType,
          fieldValue: Array.isArray(widget.fieldValue) ? [...widget.fieldValue] : widget.fieldValue,
          buttonValue: widget.buttonValue ?? null,
          exportValue: widget.exportValue ?? null,
          checkBox: !!widget.checkBox,
          radioButton: !!widget.radioButton,
          combo: !!widget.combo,
          multiSelect: !!widget.multiSelect,
          readOnly: !!widget.readOnly,
          options: (widget.options || []).map((option) => ({
            exportValue: option.exportValue,
            displayValue: option.displayValue,
          })),
        }));
      pages.push(widgets);
    }
    return { pageCount: pdf.numPages, pages };
  } finally {
    await pdf.destroy();
  }
}

/**
 * True when a decoded appearance stream contains the text, accepting the
 * common PDF encodings: literal text, ASCII hex and UTF-16BE hex.
 */
export function appearanceEncodesText(streamText, value) {
  if (!streamText || value === null || value === undefined) return false;
  const haystack = streamText.toLowerCase();
  const asciiHex = Buffer.from(String(value), 'latin1').toString('hex');
  const utf16le = Buffer.from(String(value), 'utf16le');
  const utf16be = Buffer.from(utf16le).swap16().toString('hex');
  return [String(value), asciiHex, utf16be].some((needle) =>
    haystack.includes(needle.toLowerCase()),
  );
}

function sorted(values) {
  return [...values].sort();
}

function stateNames(normal) {
  return normal?.kind === 'states' ? Object.keys(normal.states) : [];
}

function onStateName(normal) {
  return stateNames(normal).find((state) => state !== 'Off') ?? null;
}

/** Assert field types, values, editability and widget counts as seen by pdf-lib. */
export function assertFormValues(inspection, expected) {
  expect(inspection.pageCount).toBe(PAGE_COUNT);
  expect(inspection.hasXFA).toBe(false);
  expect(sorted(inspection.fieldNames)).toEqual(
    sorted(['fullName', 'subscribe', 'contactMethod', 'country', 'interests', 'referenceCode', 'newsletter']),
  );

  const { fields } = inspection;

  expect(fields.fullName.type, 'fullName type').toBe('text');
  expect(fields.fullName.value, 'fullName value').toBe(expected.fullName);
  expect(fields.fullName.readOnly, 'fullName editable').toBe(false);
  expect(fields.fullName.widgets).toHaveLength(1);

  expect(fields.subscribe.type, 'subscribe type').toBe('checkbox');
  expect(fields.subscribe.value, 'subscribe value').toBe(expected.subscribe);
  expect(fields.subscribe.readOnly, 'subscribe editable').toBe(false);
  expect(fields.subscribe.widgets).toHaveLength(1);

  expect(fields.contactMethod.type, 'contactMethod type').toBe('radio');
  expect(fields.contactMethod.value, 'contactMethod value').toBe(expected.contactMethod);
  expect(fields.contactMethod.readOnly, 'contactMethod editable').toBe(false);
  expect(fields.contactMethod.widgets).toHaveLength(RADIO_OPTIONS.length);

  expect(fields.country.type, 'country type').toBe('dropdown');
  expect(fields.country.value, 'country value').toEqual([expected.country]);
  expect(fields.country.readOnly, 'country editable').toBe(false);
  expect(fields.country.widgets).toHaveLength(1);

  expect(fields.interests.type, 'interests type').toBe('list');
  expect(sorted(fields.interests.value), 'interests value').toEqual(sorted(expected.interests));
  expect(fields.interests.readOnly, 'interests editable').toBe(false);
  expect(fields.interests.widgets).toHaveLength(1);

  expect(fields.referenceCode.type, 'referenceCode type').toBe('text');
  expect(fields.referenceCode.value, 'referenceCode value').toBe(expected.referenceCode);
  expect(fields.referenceCode.readOnly, 'referenceCode editable').toBe(false);
  expect(fields.referenceCode.widgets).toHaveLength(1);

  expect(fields.newsletter.type, 'newsletter type').toBe('checkbox');
  expect(fields.newsletter.value, 'newsletter value').toBe(expected.newsletter);
  expect(fields.newsletter.readOnly, 'newsletter editable').toBe(false);
  expect(fields.newsletter.widgets).toHaveLength(1);
}

/**
 * Assert every widget carries a non-empty normal appearance that reflects the
 * expected value, including the active /AS state for checkboxes and radios.
 */
export function assertNormalAppearances(inspection, expected) {
  const { fields } = inspection;

  for (const [name, value] of [
    ['fullName', expected.fullName],
    ['referenceCode', expected.referenceCode],
    ['country', expected.country],
  ]) {
    const widget = fields[name].widgets[0];
    expect(widget.normal?.kind, `${name} should have a normal appearance stream`).toBe('stream');
    expect(widget.normal.text.length, `${name} appearance should not be empty`).toBeGreaterThan(20);
    expect(
      appearanceEncodesText(widget.normal.text, value),
      `${name} appearance should render "${value}"`,
    ).toBe(true);
  }

  const listWidget = fields.interests.widgets[0];
  expect(listWidget.normal?.kind, 'interests should have a normal appearance stream').toBe('stream');
  expect(listWidget.normal.text.length, 'interests appearance should not be empty').toBeGreaterThan(20);
  for (const interest of expected.interests) {
    expect(
      appearanceEncodesText(listWidget.normal.text, interest),
      `interests appearance should render selected option "${interest}"`,
    ).toBe(true);
  }

  for (const [name, checked] of [
    ['subscribe', expected.subscribe],
    ['newsletter', expected.newsletter],
  ]) {
    const widget = fields[name].widgets[0];
    expect(widget.normal?.kind, `${name} should have state appearances`).toBe('states');
    const states = widget.normal.states;
    const onState = onStateName(widget.normal);
    expect(onState, `${name} should have an on-state appearance`).toBeTruthy();
    expect(states.Off, `${name} should have an Off appearance`).toBeTruthy();
    expect(states.Off.length, `${name} Off appearance should not be empty`).toBeGreaterThan(0);
    expect(states[onState].length, `${name} on appearance should not be empty`).toBeGreaterThan(0);
    if (checked) {
      expect(widget.appearanceState, `${name} should show its checked appearance`).toBe(onState);
    } else {
      expect(widget.appearanceState, `${name} should show its Off appearance`).toBe('Off');
    }
  }

  const selectedRadioIndex = RADIO_OPTIONS.indexOf(expected.contactMethod);
  expect(selectedRadioIndex, 'expected contactMethod value must be a radio option').toBeGreaterThanOrEqual(0);
  const activeRadioIndexes = [];
  fields.contactMethod.widgets.forEach((widget, index) => {
    expect(widget.normal?.kind, `contactMethod widget ${index} should have state appearances`).toBe('states');
    const states = widget.normal.states;
    const onState = onStateName(widget.normal);
    expect(onState, `contactMethod widget ${index} needs an on-state appearance`).toBeTruthy();
    expect(states.Off, `contactMethod widget ${index} needs an Off appearance`).toBeTruthy();
    expect(states.Off.length, `contactMethod widget ${index} Off appearance empty`).toBeGreaterThan(0);
    expect(states[onState].length, `contactMethod widget ${index} on appearance empty`).toBeGreaterThan(0);
    if (index === selectedRadioIndex) {
      expect(widget.appearanceState, `radio option ${RADIO_OPTIONS[index]} should be selected`).toBe(onState);
    } else {
      expect(widget.appearanceState, `radio option ${RADIO_OPTIONS[index]} should not be selected`).toBe('Off');
    }
    if (widget.appearanceState && widget.appearanceState !== 'Off') activeRadioIndexes.push(index);
  });
  expect(activeRadioIndexes, 'exactly one radio button should show a selected appearance').toEqual([
    selectedRadioIndex,
  ]);
}

/**
 * Assert that the saved copy refreshed appearances for every field whose value
 * changed, and moved checkbox/radio /AS states to match the new values.
 */
export function assertAppearancesUpdated(original, saved, initial, edits) {
  for (const name of ['fullName', 'referenceCode', 'country', 'interests']) {
    expect(
      saved.fields[name].widgets[0].normal.text,
      `${name} appearance should be regenerated for the new value`,
    ).not.toBe(original.fields[name].widgets[0].normal.text);
  }

  // Checkboxes: active appearance state must flip with the value.
  expect(original.fields.subscribe.widgets[0].appearanceState).toBe('Off');
  expect(saved.fields.subscribe.widgets[0].appearanceState).not.toBe('Off');
  expect(original.fields.newsletter.widgets[0].appearanceState).not.toBe('Off');
  expect(saved.fields.newsletter.widgets[0].appearanceState).toBe('Off');

  // Radio group: active appearance state must move from Phone to Email.
  const activeIndexes = (inspection) =>
    inspection.fields.contactMethod.widgets
      .map((widget, index) => ({ state: widget.appearanceState, index }))
      .filter(({ state }) => state && state !== 'Off')
      .map(({ index }) => index);
  expect(activeIndexes(original)).toEqual([RADIO_OPTIONS.indexOf(initial.contactMethod)]);
  expect(activeIndexes(saved)).toEqual([RADIO_OPTIONS.indexOf(edits.contactMethod)]);
}

/** Assert that PDF.js itself sees all widget types, values and options after reopen. */
export function assertPdfJsReadsDocument(pdfjs, expected) {
  expect(pdfjs.pageCount).toBe(PAGE_COUNT);

  for (let pageNumber = 1; pageNumber <= PAGE_COUNT; pageNumber += 1) {
    const widgets = pdfjs.pages[pageNumber - 1];
    expect(
      widgets.map((widget) => widget.fieldName),
      `page ${pageNumber} widget layout`,
    ).toEqual(FIELD_LAYOUT[pageNumber]);
  }

  const page1 = pdfjs.pages[0];
  const page2 = pdfjs.pages[1];

  const fullName = page1.find((widget) => widget.fieldName === 'fullName');
  expect(fullName.fieldType).toBe('Tx');
  expect(fullName.fieldValue).toBe(expected.fullName);
  expect(fullName.readOnly).toBe(false);

  const subscribe = page1.find((widget) => widget.fieldName === 'subscribe');
  expect(subscribe.fieldType).toBe('Btn');
  expect(subscribe.checkBox).toBe(true);
  expect(subscribe.radioButton).toBe(false);
  expect(subscribe.fieldValue === 'Off').toBe(!expected.subscribe);
  expect(subscribe.readOnly).toBe(false);

  const radios = page1.filter((widget) => widget.fieldName === 'contactMethod');
  expect(radios).toHaveLength(3);
  for (const radio of radios) {
    expect(radio.fieldType).toBe('Btn');
    expect(radio.radioButton).toBe(true);
    expect(radio.checkBox).toBe(false);
    expect(radio.readOnly).toBe(false);
  }
  const checkedRadioIndexes = radios
    .map((radio, index) => ({ radio, index }))
    .filter(({ radio }) => radio.fieldValue && radio.fieldValue !== 'Off' && radio.fieldValue === radio.buttonValue)
    .map(({ index }) => index);
  expect(checkedRadioIndexes, 'PDF.js should see exactly the expected radio option checked').toEqual([
    RADIO_OPTIONS.indexOf(expected.contactMethod),
  ]);

  const country = page1.find((widget) => widget.fieldName === 'country');
  expect(country.fieldType).toBe('Ch');
  expect(country.combo).toBe(true);
  expect(country.multiSelect).toBe(false);
  const countryValue = Array.isArray(country.fieldValue) ? country.fieldValue[0] : country.fieldValue;
  expect(countryValue).toBe(expected.country);
  expect(country.options.map((option) => option.displayValue)).toEqual([
    'United Kingdom',
    'United States',
    'Canada',
    'Germany',
  ]);
  expect(country.readOnly).toBe(false);

  const interests = page1.find((widget) => widget.fieldName === 'interests');
  expect(interests.fieldType).toBe('Ch');
  expect(interests.combo).toBe(false);
  expect(interests.multiSelect).toBe(true);
  const interestValues = Array.isArray(interests.fieldValue)
    ? interests.fieldValue
    : [interests.fieldValue];
  expect(sorted(interestValues)).toEqual(sorted(expected.interests));
  expect(interests.options.map((option) => option.displayValue)).toEqual([
    'Mathematics',
    'Computing',
    'Literature',
    'Physics',
  ]);
  expect(interests.readOnly).toBe(false);

  const referenceCode = page2.find((widget) => widget.fieldName === 'referenceCode');
  expect(referenceCode.fieldType).toBe('Tx');
  expect(referenceCode.fieldValue).toBe(expected.referenceCode);
  expect(referenceCode.readOnly).toBe(false);

  const newsletter = page2.find((widget) => widget.fieldName === 'newsletter');
  expect(newsletter.fieldType).toBe('Btn');
  expect(newsletter.checkBox).toBe(true);
  expect(newsletter.fieldValue === 'Off').toBe(!expected.newsletter);
  expect(newsletter.readOnly).toBe(false);
}
