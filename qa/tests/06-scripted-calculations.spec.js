import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  test,
  expect,
  APP_URL,
  ui,
  openScriptedPdf,
  scriptedFixturePath,
  textField,
  enterText,
  commitField,
  waitForCanvasRendered,
  expectScriptMessage,
  expectNoScriptMessage,
  expectSinglePageSurface,
} from './app-fixtures.js';
import { appearanceEncodesText, inspectWithPdfLib, sha256 } from './pdf-inspect.js';

const FIXTURE = scriptedFixturePath('calculations');

test.describe('Scripted PDFs - calculations, formatting, alerts and reset', () => {
  test('recalculates AFSimple_Calculate on change and formats number, date and custom display values', async ({
    page,
  }) => {
    await openScriptedPdf(page, 'calculations');
    await waitForCanvasRendered(page);

    // Ten text fields: 6 left column, 4 right column.
    await expect(ui.annotationLayer(page).getByRole('textbox')).toHaveCount(10);

    // AFNumber_Keystroke + AFSimple_Calculate("PRD") + AFNumber_Format.
    await enterText(textField(page, 'qty'), '3');
    await commitField(textField(page, 'qty'));
    await expect(textField(page, 'lineTotal')).toHaveValue('$37.50');

    // AFSimple_Calculate("SUM") + AFNumber_Format.
    await enterText(textField(page, 'feeA'), '20');
    await commitField(textField(page, 'feeA'));
    await expect(textField(page, 'totalFees')).toHaveValue('$24.50');

    await enterText(textField(page, 'feeB'), '5');
    await commitField(textField(page, 'feeB'));
    await expect(textField(page, 'totalFees')).toHaveValue('$25.00');

    // Changing a PRD input recalculates the line total.
    await enterText(textField(page, 'unitPrice'), '10.5');
    await commitField(textField(page, 'unitPrice'));
    await expect(textField(page, 'lineTotal')).toHaveValue('$31.50');

    // AFNumber_Format display formatting (thousands separator, currency, 2 decimals).
    await enterText(textField(page, 'formattedNumber'), '1234.5');
    await commitField(textField(page, 'formattedNumber'));
    await expect(textField(page, 'formattedNumber')).toHaveValue('$1,234.50');

    // AFDate_FormatEx("mmm d, yyyy") -> "Jan 15, 2027".
    await enterText(textField(page, 'eventDate'), '01/15/2027');
    await commitField(textField(page, 'eventDate'));
    await expect(textField(page, 'eventDate')).toHaveValue('Jan 15, 2027');

    // Custom format handler calling document function qaFormatTag with value assignment.
    await enterText(textField(page, 'customTag'), 'alpha');
    await commitField(textField(page, 'customTag'));
    await expect(textField(page, 'customTag')).toHaveValue('TAG-ALPHA');

    await expectNoScriptMessage(page);
  });

  test('uses app.alert and event.rc rejection for a custom handler, and assigns a normalized value on success', async ({
    page,
  }) => {
    await openScriptedPdf(page, 'calculations');
    await waitForCanvasRendered(page);

    // Invalid promo code: rejected via event.rc=false with an app.alert message.
    const promo = textField(page, 'promoCode');
    await expect(promo).toHaveValue('QA-100');
    await enterText(promo, 'BAD');
    await commitField(promo);
    await expectScriptMessage(page, /Promo code must be QA- followed by three digits/i);
    await expect(promo).toBeEditable();
    await expect(promo).toHaveValue('BAD');

    // Valid lowercase code: document functions normalize/validate it and the
    // handler assigns the normalized value via event.value.
    await enterText(promo, 'qa-200');
    await commitField(promo);
    await expectNoScriptMessage(page);
    await expect(promo).toHaveValue('QA-200');
    await expect(promo).toBeEditable();
  });

  test('recalculates before save and persists raw /V values and formatted display appearances across save and reopen', async ({
    page,
    browser,
  }, testInfo) => {
    const sourceBefore = readFileSync(FIXTURE);
    const sourceHashBefore = sha256(sourceBefore);

    await openScriptedPdf(page, 'calculations');
    await waitForCanvasRendered(page);

    await enterText(textField(page, 'qty'), '3');
    await commitField(textField(page, 'qty'));
    await expect(textField(page, 'lineTotal')).toHaveValue('$37.50');

    await enterText(textField(page, 'feeA'), '20');
    await commitField(textField(page, 'feeA'));
    await expect(textField(page, 'totalFees')).toHaveValue('$24.50');

    await enterText(textField(page, 'formattedNumber'), '1234.5');
    await commitField(textField(page, 'formattedNumber'));
    await expect(textField(page, 'formattedNumber')).toHaveValue('$1,234.50');

    await enterText(textField(page, 'eventDate'), '01/15/2027');
    await commitField(textField(page, 'eventDate'));
    await expect(textField(page, 'eventDate')).toHaveValue('Jan 15, 2027');

    await enterText(textField(page, 'promoCode'), 'qa-200');
    await commitField(textField(page, 'promoCode'));
    await expect(textField(page, 'promoCode')).toHaveValue('QA-200');

    // Final edit is made and Save is clicked immediately, without tabbing away:
    // pending format/calculation work for feeB -> totalFees must be applied
    // before serialization.
    await enterText(textField(page, 'feeB'), '5');
    await expect(ui.savePdf(page)).toBeEnabled();
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await ui.savePdf(page).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const suggestedName = download.suggestedFilename();
    expect(suggestedName).toMatch(/\.pdf$/i);
    expect(suggestedName).not.toBe('scripted-calculations.pdf');

    const savedPath = testInfo.outputPath('downloads', path.basename(suggestedName));
    mkdirSync(path.dirname(savedPath), { recursive: true });
    await download.saveAs(savedPath);
    const savedBytes = readFileSync(savedPath);

    // Source fixture unchanged.
    expect(sha256(readFileSync(FIXTURE))).toBe(sourceHashBefore);
    expect(Buffer.compare(readFileSync(FIXTURE), sourceBefore)).toBe(0);

    // Inspect the saved file: /V must hold raw values; /AP must hold display formatting.
    const saved = await inspectWithPdfLib(savedBytes);
    expect(saved.pageCount).toBe(1);
    const raw = (name) => saved.fields[name].value;
    const appearance = (name) => saved.fields[name].widgets[0].normal.text;

    const expectRawNumber = (name, expected) => {
      const value = String(raw(name)).trim();
      expect(value, `${name} raw value must not contain currency or grouping formatting`).not.toMatch(/[$,\s]/);
      expect(Number(value), `${name} raw numeric value`).toBeCloseTo(expected, 6);
    };
    const expectAppearanceText = (name, text) => {
      expect(saved.fields[name].widgets[0].normal.kind, `${name} normal appearance`).toBe('stream');
      expect(
        appearanceEncodesText(appearance(name), text),
        `${name} appearance should show formatted "${text}" (got ${JSON.stringify(appearance(name).slice(0, 200))})`,
      ).toBe(true);
    };

    // Raw values after pre-save calculation.
    expect(raw('qty')).toBe('3');
    expectRawNumber('feeA', 20);
    expectRawNumber('feeB', 5);
    expectRawNumber('lineTotal', 37.5);
    expectRawNumber('totalFees', 25);
    expectRawNumber('formattedNumber', 1234.5);
    expect(String(raw('formattedNumber'))).not.toContain('$');
    expect(String(raw('formattedNumber'))).not.toContain(',');
    expect(raw('formattedNumber')).not.toBe('$1,234.50');
    expect(raw('eventDate')).toBe('01/15/2027');
    expect(raw('eventDate')).not.toBe('Jan 15, 2027');
    expect(raw('promoCode')).toBe('QA-200');

    // Display formatting persisted in appearances.
    expectAppearanceText('lineTotal', '$37.50');
    expectAppearanceText('totalFees', '$25.00');
    expectAppearanceText('formattedNumber', '$1,234.50');
    expectAppearanceText('eventDate', 'Jan 15, 2027');
    expectAppearanceText('promoCode', 'QA-200');

    // Reopen the saved copy in a fresh browser session: formatted display
    // values must be shown while the file itself kept raw /V values above.
    const freshContext = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1440, height: 1000 },
    });
    const freshPage = await freshContext.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await freshPage.getByTestId('file-input').setInputFiles(savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggestedName));
      await expect(freshPage.getByTestId('page-total')).toHaveText(/of\s+1\b/i);
      await expectSinglePageSurface(freshPage);
      await waitForCanvasRendered(freshPage);

      await expect(textField(freshPage, 'lineTotal')).toHaveValue('$37.50');
      await expect(textField(freshPage, 'totalFees')).toHaveValue('$25.00');
      await expect(textField(freshPage, 'formattedNumber')).toHaveValue('$1,234.50');
      await expect(textField(freshPage, 'eventDate')).toHaveValue('Jan 15, 2027');
      await expect(textField(freshPage, 'promoCode')).toHaveValue('QA-200');
      await expect(textField(freshPage, 'qty')).toHaveValue('3');
      await expect(textField(freshPage, 'feeA')).toHaveValue('20');
      await expect(textField(freshPage, 'feeB')).toHaveValue('5');
      await expectNoScriptMessage(freshPage);

      // The reopened copy is still live: editing a fee recalculates again.
      await textField(freshPage, 'feeA').fill('30');
      await commitField(textField(freshPage, 'feeA'));
      await expect(textField(freshPage, 'totalFees')).toHaveValue('$35.00');
    } finally {
      await freshContext.close();
    }
  });
});
