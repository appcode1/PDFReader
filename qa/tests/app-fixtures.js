/**
 * Shared Playwright fixtures and selector helpers for the QA suite.
 *
 * The application under test is expected at APP_URL (default Vite preview /
 * launcher URL http://127.0.0.1:4173/). If nothing is listening there, every
 * test is skipped with an explanatory message instead of failing, so the suite
 * can be collected and run while the app is still being built.
 */
import { test as base, expect } from 'playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EDITS,
  INVALID_FILENAME,
  PAGE_COUNT,
  RADIO_OPTIONS,
  SOURCE_FILENAME,
} from './expected-values.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const QA_ROOT = path.resolve(__dirname, '..');
export const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4173/';
export const GENERATED_DIR = path.join(QA_ROOT, 'fixtures', 'generated');
export const FIXTURE_PATH = path.join(GENERATED_DIR, SOURCE_FILENAME);
export const INVALID_PATH = path.join(GENERATED_DIR, INVALID_FILENAME);

/** data-testid values from qa/SELECTORS.md. */
export const TEST_IDS = Object.freeze({
  fileInput: 'file-input',
  filename: 'document-filename',
  pageInput: 'page-input',
  pageTotal: 'page-total',
  prevPage: 'prev-page',
  nextPage: 'next-page',
  zoomIn: 'zoom-in',
  zoomOut: 'zoom-out',
  zoomLevel: 'zoom-level',
  savePdf: 'save-pdf',
  printPdf: 'print-pdf',
  statusMessage: 'status-message',
  errorMessage: 'error-message',
  pdfCanvas: 'pdf-canvas',
  annotationLayer: 'annotation-layer',
  scriptMessage: 'script-message',
});

export const ui = {
  fileInput: (page) => page.getByTestId(TEST_IDS.fileInput),
  filename: (page) => page.getByTestId(TEST_IDS.filename),
  pageInput: (page) => page.getByTestId(TEST_IDS.pageInput),
  pageTotal: (page) => page.getByTestId(TEST_IDS.pageTotal),
  prevPage: (page) => page.getByTestId(TEST_IDS.prevPage),
  nextPage: (page) => page.getByTestId(TEST_IDS.nextPage),
  zoomIn: (page) => page.getByTestId(TEST_IDS.zoomIn),
  zoomOut: (page) => page.getByTestId(TEST_IDS.zoomOut),
  zoomLevel: (page) => page.getByTestId(TEST_IDS.zoomLevel),
  savePdf: (page) => page.getByTestId(TEST_IDS.savePdf),
  printButton: (page) => page.getByTestId(TEST_IDS.printPdf),
  statusMessage: (page) => page.getByTestId(TEST_IDS.statusMessage),
  errorMessage: (page) => page.getByTestId(TEST_IDS.errorMessage),
  pdfCanvas: (page) => page.getByTestId(TEST_IDS.pdfCanvas),
  annotationLayer: (page) => page.getByTestId(TEST_IDS.annotationLayer),
  scriptMessage: (page) => page.getByTestId(TEST_IDS.scriptMessage),
};

export const SCRIPTED_FIXTURE_FILES = Object.freeze({
  calculations: 'scripted-calculations.pdf',
  validation: 'scripted-validation.pdf',
  forbidden: 'scripted-forbidden.pdf',
  timeout: 'scripted-timeout.pdf',
  errors: 'scripted-errors.pdf',
});

export function scriptedFixturePath(key) {
  return path.join(GENERATED_DIR, SCRIPTED_FIXTURE_FILES[key]);
}

export function boundaryFixturePath(fileName) {
  return path.join(GENERATED_DIR, fileName);
}

export async function openBoundaryPdf(page, fileName) {
  await openPdfWithPageCount(page, boundaryFixturePath(fileName), 1);
}

/**
 * Accessible-name pattern for a PDF field: accepts the raw camelCase PDF field
 * name or the split-camelCase form ("promoCode" or "Promo code"), as required
 * by qa/SELECTORS.md. Anchored so "evalProbe" cannot also match
 * "Eval probe result".
 */
export function fieldNameRegex(fieldName) {
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = fieldName
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean);
  const splitForm = words.map(escape).join('[\\s_-]*');
  return new RegExp(`^(?:${escape(fieldName)}|${splitForm})$`, 'i');
}

/** Text widget inside the current page's annotation layer, matched by accessible name. */
export function textField(page, fieldName) {
  return ui.annotationLayer(page).getByRole('textbox', { name: fieldNameRegex(fieldName) });
}

/**
 * Form widgets are located by accessible role + name inside the current
 * page's annotation layer. Names accept either the printed label or the PDF
 * field name (see qa/SELECTORS.md).
 */
export const fields = {
  fullName: (page) => ui.annotationLayer(page).getByRole('textbox', { name: /full\s*name|fullName/i }),
  subscribe: (page) => ui.annotationLayer(page).getByRole('checkbox', { name: /subscribe/i }),
  // The radio buttons are located by role with a non-empty accessible name.
  // The current-page annotation layer holds only this group's three radios,
  // in PDF option order (Email, Phone, Post). See qa/SELECTORS.md.
  contactMethod: (page) => ui.annotationLayer(page).getByRole('radio', { name: /.+/ }),
  radioOption: (page, index) => fields.contactMethod(page).nth(index),
  email: (page) => fields.radioOption(page, 0),
  phone: (page) => fields.radioOption(page, 1),
  post: (page) => fields.radioOption(page, 2),
  country: (page) => ui.annotationLayer(page).getByRole('combobox', { name: /country/i }),
  interests: (page) => ui.annotationLayer(page).getByRole('listbox', { name: /interests/i }),
  referenceCode: (page) => ui.annotationLayer(page).getByRole('textbox', { name: /reference\s*code|referenceCode/i }),
  newsletter: (page) => ui.annotationLayer(page).getByRole('checkbox', { name: /newsletter/i }),
};

let workerProbeResult = null;

async function probeApp() {
  try {
    const response = await fetch(APP_URL, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    return { ok: true, reason: '' };
  } catch (error) {
    return { ok: false, reason: error?.cause?.code || error?.message || String(error) };
  }
}

export const test = base.extend({
  appStatus: [
    async ({}, use) => {
      if (!workerProbeResult) workerProbeResult = await probeApp();
      await use(workerProbeResult);
    },
    { scope: 'worker' },
  ],

  // Override the built-in page fixture: skip with a clear reason when the app
  // is not reachable, otherwise navigate to APP_URL before each test.
  page: async ({ page, appStatus }, use) => {
    test.skip(
      !appStatus.ok,
      `App under test is not reachable at ${APP_URL} (${appStatus.reason}). ` +
        'Start the app/launcher and set APP_URL if it uses another port; see qa/README.md.',
    );
    // Deterministic File System Access stub: the native Save As picker cannot
    // be driven from Playwright, so "Save copy" receives a fake writable handle
    // whose close() triggers an ordinary browser download with the suggested
    // name. Tests can override __pdfReaderSavePicker.handler or remove
    // window.showSaveFilePicker to exercise a custom filename/native cancel or
    // the in-app filename dialog fallback.
    await page.addInitScript(() => {
      const picker = { calls: [], handler: null };
      window.__pdfReaderSavePicker = picker;
      window.showSaveFilePicker = async (options = {}) => {
        const suggestedName =
          options && typeof options.suggestedName === 'string' && options.suggestedName
            ? options.suggestedName
            : 'document.pdf';
        picker.calls.push({ suggestedName, types: options && options.types });
        if (typeof picker.handler === 'function') return picker.handler(options);
        const chunks = [];
        return {
          name: suggestedName,
          async createWritable() {
            return {
              async write(chunk) {
                chunks.push(chunk);
              },
              async close() {
                const blob = new Blob(chunks, { type: 'application/pdf' });
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = suggestedName;
                link.style.display = 'none';
                document.body.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 10000);
              },
              async abort() {},
            };
          },
        };
      };
    });
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await use(page);
  },
});

export { expect };

/** Skip reason helper for specs that need a custom precondition. */
export function appUnavailableReason(appStatus) {
  return `App under test is not reachable at ${APP_URL} (${appStatus.reason}).`;
}

export function skipIfAppUnavailable(appStatus) {
  test.skip(!appStatus.ok, appUnavailableReason(appStatus));
}

/**
 * Release contract: the viewer mounts exactly one current page only.
 * There must be exactly one pdf-canvas and one annotation-layer in the DOM.
 */
export async function expectSinglePageSurface(page) {
  await expect(ui.pdfCanvas(page), 'exactly one pdf-canvas should be mounted').toHaveCount(1);
  await expect(ui.pdfCanvas(page), 'the current pdf-canvas should be visible').toBeVisible();
  await expect(ui.annotationLayer(page), 'exactly one annotation-layer should be mounted').toHaveCount(1);
  await expect(ui.annotationLayer(page), 'the current annotation-layer should be visible').toBeVisible();
}

/** Open a PDF through the app's file input and wait for the document-ready UI. */
export async function openPdfWithPageCount(page, filePath, pageCount) {
  const expectedName = path.basename(filePath);
  await ui.fileInput(page).setInputFiles(filePath);
  await expect(ui.filename(page)).toHaveText(expectedName, { timeout: 25_000 });
  await expect(ui.pageTotal(page)).toHaveText(new RegExp(`of\\s+${pageCount}\\b`, 'i'));
  await expectSinglePageSurface(page);
}

/** Open the main three-page form fixture. */
export async function openPdf(page, filePath = FIXTURE_PATH) {
  await openPdfWithPageCount(page, filePath, PAGE_COUNT);
}

/** Open one of the single-page scripted fixtures by key (calculations, validation, ...). */
export async function openScriptedPdf(page, key) {
  await openPdfWithPageCount(page, scriptedFixturePath(key), 1);
}

/** Commit a field by leaving it with the keyboard (fires change/blur/validate/format). */
export async function commitField(locator) {
  await locator.press('Tab');
}

/**
 * Replace a text field's contents the way a keyboard user does. Some formatted
 * fields switch from display text to the raw value on focus, so select-all
 * before typing guarantees the new value replaces the old one.
 */
export async function enterText(locator, value) {
  await locator.focus();
  await locator.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  if (value === '') {
    await locator.press('Backspace');
  } else {
    await locator.pressSequentially(String(value), { delay: 0 });
  }
}

export async function expectScriptMessage(page, pattern) {
  const message = ui.scriptMessage(page);
  await expect(message).toBeVisible();
  await expect(message).toContainText(pattern);
  return message;
}

export async function expectNoScriptMessage(page) {
  await expect(ui.scriptMessage(page)).toBeHidden();
}

export async function expectCurrentPage(page, pageNumber, total = PAGE_COUNT) {
  await expect(ui.pageInput(page)).toHaveValue(String(pageNumber));
  await expect(ui.pageTotal(page)).toHaveText(new RegExp(`of\\s+${total}\\b`, 'i'));
}

export async function jumpToPage(page, value) {
  const input = ui.pageInput(page);
  await input.fill(String(value));
  await input.press('Enter');
}

export async function selectedValues(locator) {
  const values = await locator.evaluate((element) =>
    Array.from(element.selectedOptions || []).map((option) => (option.value || option.textContent || '').trim()),
  );
  return values.sort();
}

export async function checkedRadioCount(page) {
  return ui
    .annotationLayer(page)
    .getByRole('radio')
    .evaluateAll((elements) => elements.filter((element) => element.checked).length);
}

/** Assert values currently shown in page 1 widgets. */
export async function expectPageOneValues(page, expected) {
  await expect(fields.fullName(page)).toHaveValue(expected.fullName);
  if (expected.subscribe) {
    await expect(fields.subscribe(page)).toBeChecked();
  } else {
    await expect(fields.subscribe(page)).not.toBeChecked();
  }
  await expect(fields.contactMethod(page)).toHaveCount(RADIO_OPTIONS.length);
  for (let index = 0; index < RADIO_OPTIONS.length; index += 1) {
    const option = fields.radioOption(page, index);
    if (RADIO_OPTIONS[index] === expected.contactMethod) {
      await expect(option, `radio ${RADIO_OPTIONS[index]} should be checked`).toBeChecked();
    } else {
      await expect(option, `radio ${RADIO_OPTIONS[index]} should not be checked`).not.toBeChecked();
    }
  }
  expect(await checkedRadioCount(page), 'exactly one radio button should be selected').toBe(1);
  await expect(fields.country(page)).toHaveValue(expected.country);
  expect(await selectedValues(fields.interests(page))).toEqual([...expected.interests].sort());
}

/** Assert values currently shown in page 2 widgets. */
export async function expectPageTwoValues(page, expected) {
  await expect(fields.referenceCode(page)).toHaveValue(expected.referenceCode);
  if (expected.newsletter) {
    await expect(fields.newsletter(page)).toBeChecked();
  } else {
    await expect(fields.newsletter(page)).not.toBeChecked();
  }
}

/** Apply every edit on page 1 (the caller must already be on page 1). */
export async function fillPageOneEdits(page) {
  await fields.fullName(page).fill(EDITS.fullName);
  await fields.subscribe(page).check();
  await fields.email(page).check();
  await fields.country(page).selectOption({ label: EDITS.country });
  await fields.interests(page).selectOption(EDITS.interests.map((value) => ({ label: value })));
}

/** Apply every edit across pages 1 and 2, ending on page 2. */
export async function applyAllEdits(page) {
  await expectCurrentPage(page, 1);
  await fillPageOneEdits(page);
  await ui.nextPage(page).click();
  await expectCurrentPage(page, 2);
  await fields.referenceCode(page).fill(EDITS.referenceCode);
  await fields.newsletter(page).uncheck();
}

export async function canvasStats(page) {
  return ui.pdfCanvas(page).evaluate((canvas) => {
    const width = canvas.width;
    const height = canvas.height;
    const rect = canvas.getBoundingClientRect();
    if (!width || !height) {
      return { width, height, cssWidth: rect.width, cssHeight: rect.height, nonWhiteRatio: 0, signature: '0-0' };
    }
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const data = context.getImageData(0, 0, width, height).data;
    let nonWhite = 0;
    let total = 0;
    let hash1 = 2166136261;
    let hash2 = 5381;
    const stepX = Math.max(1, Math.floor(width / 200));
    const stepY = Math.max(1, Math.floor(height / 200));
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const index = (y * width + x) * 4;
        const r = data[index];
        const g = data[index + 1];
        const b = data[index + 2];
        const a = data[index + 3];
        total += 1;
        if (a > 0 && (r < 245 || g < 245 || b < 245)) nonWhite += 1;
        hash1 = Math.imul(hash1 ^ (r + g * 3 + b * 7 + a * 11), 16777619) >>> 0;
        hash2 = ((hash2 * 33) ^ (r + g + b + a)) >>> 0;
      }
    }
    return {
      width,
      height,
      cssWidth: rect.width,
      cssHeight: rect.height,
      nonWhiteRatio: total ? nonWhite / total : 0,
      signature: `${hash1.toString(16)}-${hash2.toString(16)}`,
    };
  });
}

/** Wait until the current canvas has real rendered ink (not blank/white). */
export async function waitForCanvasRendered(page, minRatio = 0.02) {
  await expect(ui.pdfCanvas(page)).toBeVisible();
  await expect
    .poll(
      async () => {
        try {
          return (await canvasStats(page)).nonWhiteRatio;
        } catch {
          return 0;
        }
      },
      { timeout: 20_000, message: 'pdf-canvas should contain rendered page content' },
    )
    .toBeGreaterThan(minRatio);
}

export async function zoomPercent(page) {
  const text = await ui.zoomLevel(page).textContent();
  const match = /(\d+(?:\.\d+)?)\s*%/.exec(text || '');
  expect(match, `zoom-level should contain a percentage, got ${JSON.stringify(text)}`).not.toBeNull();
  return Number.parseFloat(match[1]);
}

/** Every visible widget control on the current page must sit over the canvas. */
export async function expectWidgetsInsideCanvas(page, expectedCount) {
  const canvasBox = await ui.pdfCanvas(page).boundingBox();
  expect(canvasBox, 'pdf-canvas should have a bounding box').not.toBeNull();
  const controls = ui.annotationLayer(page).locator('input:not([type="hidden"]), select, textarea');
  await expect(controls).toHaveCount(expectedCount);
  for (let index = 0; index < expectedCount; index += 1) {
    const box = await controls.nth(index).boundingBox();
    expect(box, `widget ${index} should have a bounding box`).not.toBeNull();
    expect(box.width, `widget ${index} width`).toBeGreaterThan(0);
    expect(box.height, `widget ${index} height`).toBeGreaterThan(0);
    const tolerance = 8;
    expect(box.x, `widget ${index} left edge`).toBeGreaterThanOrEqual(canvasBox.x - tolerance);
    expect(box.y, `widget ${index} top edge`).toBeGreaterThanOrEqual(canvasBox.y - tolerance);
    expect(box.x + box.width, `widget ${index} right edge`).toBeLessThanOrEqual(
      canvasBox.x + canvasBox.width + tolerance,
    );
    expect(box.y + box.height, `widget ${index} bottom edge`).toBeLessThanOrEqual(
      canvasBox.y + canvasBox.height + tolerance,
    );
  }
}
