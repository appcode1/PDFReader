import {
  test,
  expect,
  ui,
  fields,
  FIXTURE_PATH,
  INVALID_PATH,
  openPdf,
  expectSinglePageSurface,
  waitForCanvasRendered,
} from './app-fixtures.js';
import { PAGE_COUNT, SOURCE_FILENAME } from './expected-values.js';

const PLAIN_LANGUAGE_PDF_PROBLEM =
  /(not|invalid|isn['’]t|can['’]t|cannot|couldn['’]t|could not|unable|damaged|corrupt|unsupported)/i;

test.describe('Invalid file handling', () => {
  test('rejects plain text renamed to .pdf with a clear error, then opens a valid fixture without restarting', async ({
    page,
  }) => {
    await ui.fileInput(page).setInputFiles(INVALID_PATH);

    const error = ui.errorMessage(page);
    await expect(error).toBeVisible();
    await expect(error).toContainText(/pdf/i);
    await expect(error).toContainText(PLAIN_LANGUAGE_PDF_PROBLEM);

    // No document may be presented as loaded, and Save must stay disabled.
    await expect(ui.savePdf(page)).toBeDisabled();
    await expect(ui.pdfCanvas(page)).toHaveCount(0);
    await expect(ui.annotationLayer(page)).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('textbox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('checkbox')).toHaveCount(0);
    await expect(ui.pageTotal(page)).toHaveText(/of\s+0\b/i);

    // Recover by selecting a valid file in the same session.
    await ui.fileInput(page).setInputFiles(FIXTURE_PATH);
    await expect(ui.filename(page)).toHaveText(SOURCE_FILENAME);
    await expect(ui.pageTotal(page)).toHaveText(new RegExp(`of\\s+${PAGE_COUNT}\\b`, 'i'));
    await expectSinglePageSurface(page);
    await waitForCanvasRendered(page);
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(fields.fullName(page)).toBeVisible();
    await expect(ui.savePdf(page)).toBeEnabled();
  });

  test('clears the previous document so no stale pages or fields remain after an invalid selection', async ({
    page,
  }) => {
    await openPdf(page);
    await waitForCanvasRendered(page);
    await expect(fields.fullName(page)).toBeVisible();

    // Replace with the invalid file (no edits made, so no discard prompt).
    await ui.fileInput(page).setInputFiles(INVALID_PATH);

    await expect(ui.errorMessage(page)).toBeVisible();
    await expect(ui.errorMessage(page)).toContainText(/pdf/i);
    await expect(ui.pdfCanvas(page)).toHaveCount(0);
    await expect(ui.annotationLayer(page)).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('textbox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('checkbox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('radio')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('combobox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('listbox')).toHaveCount(0);
    await expect(ui.savePdf(page)).toBeDisabled();
    await expect(ui.pageTotal(page)).toHaveText(/of\s+0\b/i);

    // Another selection still works without restarting the app.
    await ui.fileInput(page).setInputFiles(FIXTURE_PATH);
    await expect(ui.filename(page)).toHaveText(SOURCE_FILENAME);
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(ui.pageTotal(page)).toHaveText(new RegExp(`of\\s+${PAGE_COUNT}\\b`, 'i'));
    await expectSinglePageSurface(page);
    await waitForCanvasRendered(page);
    await expect(fields.fullName(page)).toBeVisible();
  });
});
