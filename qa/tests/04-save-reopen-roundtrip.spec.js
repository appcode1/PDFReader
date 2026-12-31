import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  test,
  expect,
  APP_URL,
  FIXTURE_PATH,
  ui,
  fields,
  openPdf,
  expectCurrentPage,
  expectSinglePageSurface,
  waitForCanvasRendered,
  expectPageOneValues,
  expectPageTwoValues,
  applyAllEdits,
} from './app-fixtures.js';
import { EDITS, INITIAL, PAGE_COUNT, SOURCE_FILENAME } from './expected-values.js';
import {
  assertAppearancesUpdated,
  assertFormValues,
  assertNormalAppearances,
  assertPdfJsReadsDocument,
  inspectWithPdfJs,
  inspectWithPdfLib,
  sha256,
} from './pdf-inspect.js';

test.describe('Save copy, persistence and source integrity', () => {
  test('saves an editable copy via the Save flow, preserves source bytes, and reopens with values and appearances', async ({
    page,
    browser,
  }, testInfo) => {
    // Capture the original fixture bytes before the app ever sees the file.
    const sourceBefore = readFileSync(FIXTURE_PATH);
    const sourceHashBefore = sha256(sourceBefore);
    const originalInspection = await inspectWithPdfLib(sourceBefore);
    assertFormValues(originalInspection, INITIAL);
    assertNormalAppearances(originalInspection, INITIAL);
    assertPdfJsReadsDocument(await inspectWithPdfJs(sourceBefore), INITIAL);

    await openPdf(page);
    await waitForCanvasRendered(page);
    await expect(ui.savePdf(page)).toBeEnabled();

    // Edit every field on pages 1 and 2. The last action leaves the text
    // input focused and the Save button is clicked immediately afterwards, so
    // the app must capture the pending edit before serializing.
    await applyAllEdits(page);
    await expectCurrentPage(page, 2);

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await ui.savePdf(page).click();
    const download = await downloadPromise;

    expect(await download.failure(), 'download should complete without a browser failure').toBeNull();
    const suggestedName = download.suggestedFilename();
    expect(suggestedName, 'suggested filename should be a PDF').toMatch(/\.pdf$/i);
    expect(suggestedName, 'suggested filename must differ from the source filename').not.toBe(SOURCE_FILENAME);
    expect(suggestedName.toLowerCase(), 'suggested filename must not be the invalid fixture').not.toBe(
      'invalid-text.pdf',
    );

    // The UI must report the save/download, not just silently fire a request.
    await expect(ui.statusMessage(page)).toBeVisible();
    await expect(ui.statusMessage(page)).toContainText(/save|saved|download|copy/i);

    // Save the browser download to a real path in this test's output folder
    // and inspect the bytes that actually reached disk.
    const savedPath = testInfo.outputPath('downloads', path.basename(suggestedName));
    mkdirSync(path.dirname(savedPath), { recursive: true });
    await download.saveAs(savedPath);
    const savedBytes = readFileSync(savedPath);
    expect(savedBytes.length, 'saved copy should not be empty').toBeGreaterThan(1000);
    expect(savedBytes.subarray(0, 5).toString('latin1'), 'saved copy should start with a PDF header').toBe('%PDF-');
    expect(path.resolve(savedPath)).not.toBe(path.resolve(FIXTURE_PATH));

    // The original file on disk must be byte-identical after saving.
    const sourceAfter = readFileSync(FIXTURE_PATH);
    const sourceHashAfter = sha256(sourceAfter);
    expect(sourceHashAfter, 'source SHA-256 must be unchanged after save').toBe(sourceHashBefore);
    expect(Buffer.compare(sourceAfter, sourceBefore), 'source bytes must be identical after save').toBe(0);

    // Structural checks on the downloaded copy with pdf-lib: still an
    // editable 3-page AcroForm with every value and refreshed appearances.
    const savedInspection = await inspectWithPdfLib(savedBytes);
    expect(savedInspection.pageCount).toBe(PAGE_COUNT);
    assertFormValues(savedInspection, EDITS);
    assertNormalAppearances(savedInspection, EDITS);
    assertAppearancesUpdated(originalInspection, savedInspection, INITIAL, EDITS);

    // PDF.js independently reads the saved copy as the same editable widgets.
    assertPdfJsReadsDocument(await inspectWithPdfJs(savedBytes), EDITS);

    // Reopen the saved copy in a completely fresh browser context/session.
    const freshContext = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1440, height: 1000 },
    });
    const freshPage = await freshContext.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await openPdf(freshPage, savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggestedName));
      await waitForCanvasRendered(freshPage);

      // Values and field types persist in the reopened document.
      await expectCurrentPage(freshPage, 1);
      await expectSinglePageSurface(freshPage);
      await expectPageOneValues(freshPage, EDITS);
      await ui.nextPage(freshPage).click();
      await expectCurrentPage(freshPage, 2);
      await expectSinglePageSurface(freshPage);
      await expect(fields.fullName(freshPage)).toHaveCount(0);
      await expectPageTwoValues(freshPage, EDITS);

      // The restored copy must still be editable (not flattened or read-only).
      await fields.referenceCode(freshPage).fill('QA-2027');
      await expect(fields.referenceCode(freshPage)).toHaveValue('QA-2027');
      await fields.newsletter(freshPage).check();
      await expect(fields.newsletter(freshPage)).toBeChecked();
      await ui.prevPage(freshPage).click();
      await expectCurrentPage(freshPage, 1);
      await expectSinglePageSurface(freshPage);
      await fields.fullName(freshPage).fill('Ada 43');
      await expect(fields.fullName(freshPage)).toHaveValue('Ada 43');
    } finally {
      await freshContext.close();
    }

    // Saving and reopening must never have touched the original fixture.
    expect(sha256(readFileSync(FIXTURE_PATH)), 'source file stayed byte-identical through reopen').toBe(
      sourceHashBefore,
    );
  });
});
