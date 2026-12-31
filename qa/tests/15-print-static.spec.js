import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { test, expect, ui, fields, openPdf, waitForCanvasRendered, APP_URL } from './app-fixtures.js';
import { sha256 } from './pdf-inspect.js';

/**
 * Print button: builds a flattened static PDF of all filled pages (AcroForm
 * pages are rasterised with PDF.js print/annotationStorage rendering, pure XFA
 * pages with XfaLayer + html2canvas) and saves it through the same
 * filename/location picker or fallback dialog as Save copy. The static copy has
 * no form fields, does not change the editable document's dirty state, and is
 * named <source>-printed.pdf by default.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILES_DIR = path.resolve(__dirname, '..', '..', 'pdf-files');

async function savePdfToTest(page, testInfo, download, name) {
  const suggested = download.suggestedFilename();
  const savedPath = testInfo.outputPath('print-downloads', name || suggested);
  mkdirSync(path.dirname(savedPath), { recursive: true });
  await download.saveAs(savedPath);
  return { suggested, savedPath, bytes: readFileSync(savedPath) };
}

test.describe('Print - flattened static PDF of all filled pages', () => {
  test('AcroForm fixture prints all pages to a static PDF with no form fields and keeps edits unsaved', async ({ page }, testInfo) => {
    const downloads = [];
    page.on('download', (d) => downloads.push(d));

    await openPdf(page);
    await waitForCanvasRendered(page);
    await fields.fullName(page).fill('Print Name');
    await fields.subscribe(page).check();
    await fields.email(page).check();
    await fields.country(page).selectOption({ label: 'Canada' });
    await fields.interests(page).selectOption([{ label: 'Computing' }, { label: 'Physics' }]);
    await expect(page.locator('#dirtyBadge')).toBeVisible();
    await expect(ui.printButton(page)).toBeEnabled();

    const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
    await ui.printButton(page).click();
    const download = await downloadPromise;
    const { suggested, bytes } = await savePdfToTest(page, testInfo, download);

    expect(suggested).toBe('qa-form-fixture-printed.pdf');
    expect(await page.evaluate(() => window.__pdfReaderSavePicker.calls[0].suggestedName)).toBe(
      'qa-form-fixture-printed.pdf',
    );
    await expect(ui.statusMessage(page)).toContainText(/Saved a static PDF as “qa-form-fixture-printed\.pdf”/i);
    await expect(ui.errorMessage(page)).toBeHidden();

    const staticDoc = await PDFDocument.load(bytes);
    expect(staticDoc.getPageCount(), 'all three pages must be printed').toBe(3);
    expect(staticDoc.getForm().getFields(), 'printed copy must have no interactive fields').toHaveLength(0);
    for (const pdfPage of staticDoc.getPages()) {
      const { width, height } = pdfPage.getSize();
      expect(width).toBeCloseTo(612, 0);
      expect(height).toBeCloseTo(792, 0);
    }
    expect(bytes.byteLength).toBeGreaterThan(20_000);

    // Static printing is not saving the editable copy: edits remain unsaved.
    await expect(page.locator('#dirtyBadge')).toBeVisible();
    await expect(fields.fullName(page)).toHaveValue('Print Name');
    await expect(ui.savePdf(page)).toBeEnabled();
    expect(downloads).toHaveLength(1);

    // Ctrl+P uses the same static-PDF picker flow and remembers the printed name.
    const secondDownload = page.waitForEvent('download', { timeout: 60_000 });
    await page.keyboard.press('Control+p');
    const download2 = await secondDownload;
    expect(download2.suggestedFilename()).toBe('qa-form-fixture-printed.pdf');
    expect(await page.evaluate(() => window.__pdfReaderSavePicker.calls.length)).toBe(2);
  });

  test('Print fallback dialog names the static PDF, validates and cancels without saving', async ({ page }) => {
    const downloads = [];
    page.on('download', (d) => downloads.push(d));
    await openPdf(page);
    await waitForCanvasRendered(page);
    await fields.fullName(page).fill('Dialog Print');
    // Force the in-app filename dialog fallback.
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });

    const dialog = page.locator('#saveNameDialog');
    const input = page.locator('#saveNameInput');

    await ui.printButton(page).click();
    await expect(dialog).toBeVisible();
    await expect(page.locator('#saveNameTitle')).toHaveText('Name your static PDF');
    await expect(input).toHaveValue('qa-form-fixture-printed.pdf');
    await expect(page.locator('#confirmSaveNameBtn')).toHaveText('Save static PDF');
    await page.locator('#cancelSaveNameBtn').click();
    await expect(dialog).not.toBeVisible();
    expect(downloads).toHaveLength(0);
    await expect(page.locator('#dirtyBadge')).toBeVisible();

    await ui.printButton(page).click();
    await expect(dialog).toBeVisible();
    await input.fill('qa-form-fixture.pdf');
    await page.locator('#confirmSaveNameBtn').click();
    await expect(page.locator('#saveNameError')).toContainText(/different name from the original/i);
    expect(downloads).toHaveLength(0);

    await input.fill('My Static Print');
    const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
    await page.locator('#confirmSaveNameBtn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('My Static Print.pdf');
    await expect(dialog).not.toBeVisible();
    await expect(ui.statusMessage(page)).toContainText(/Saved a static PDF as “My Static Print\.pdf”/i);
    const staticDoc = await PDFDocument.load(readFileSync(await download.path()));
    expect(staticDoc.getPageCount()).toBe(3);
    expect(staticDoc.getForm().getFields()).toHaveLength(0);
    await expect(page.locator('#dirtyBadge')).toBeVisible();
  });

  test('encrypted XFA form imm0008e.pdf prints all 6 pages to a static PDF with filled values', async ({ page }, testInfo) => {
    const sourcePath = path.join(FILES_DIR, 'imm0008e.pdf');
    const sourceHashBefore = sha256(readFileSync(sourcePath));

    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await ui.fileInput(page).setInputFiles(sourcePath);
    await expect(ui.filename(page)).toHaveText('imm0008e.pdf', { timeout: 30_000 });
    await expect(page.locator('#app')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await expect(ui.printButton(page)).toBeEnabled();
    await expect(ui.savePdf(page)).toBeEnabled();

    const layer = ui.annotationLayer(page);
    const textareas = layer.locator('textarea:visible');
    let familyIndex = -1;
    let givenIndex = -1;
    for (let i = 0; i < (await textareas.count()); i += 1) {
      const aria = (await textareas.nth(i).getAttribute('aria-label')) || '';
      if (familyIndex < 0 && /Family name/i.test(aria)) familyIndex = i;
      if (givenIndex < 0 && /Given name/i.test(aria)) givenIndex = i;
    }
    await textareas.nth(familyIndex).fill('PRINT FAMILY');
    await textareas.nth(givenIndex).fill('PRINT GIVEN');
    await layer.getByRole('combobox', { name: /Question 1.*program under which/i }).selectOption({ label: 'Family' });
    await expect(page.locator('#dirtyBadge')).toBeVisible();

    const downloadPromise = page.waitForEvent('download', { timeout: 90_000 });
    await ui.printButton(page).click();
    const download = await downloadPromise;
    const { suggested, bytes } = await savePdfToTest(page, testInfo, download);

    expect(suggested).toBe('imm0008e-printed.pdf');
    await expect(ui.statusMessage(page)).toContainText(/Saved a static PDF as “imm0008e-printed\.pdf”/i);
    await expect(ui.errorMessage(page)).toBeHidden();

    const staticDoc = await PDFDocument.load(bytes);
    expect(staticDoc.getPageCount(), 'whole XFA document must be printed').toBe(6);
    expect(staticDoc.getForm().getFields(), 'static PDF must not contain XFA/AcroForm fields').toHaveLength(0);
    for (const pdfPage of staticDoc.getPages()) {
      const { width, height } = pdfPage.getSize();
      expect(width).toBeCloseTo(612, 0);
      expect(height).toBeCloseTo(792, 0);
    }
    expect(bytes.byteLength).toBeGreaterThan(50_000);
    // Printed static copy is unencrypted image pages; source file is untouched.
    expect(bytes.toString('latin1')).not.toContain('/Encrypt');
    expect(sha256(readFileSync(sourcePath))).toBe(sourceHashBefore);
    // Editable XFA session and dirty state are unchanged by printing.
    await expect(page.locator('#dirtyBadge')).toBeVisible();
    await expect(textareas.nth(familyIndex)).toHaveValue('PRINT FAMILY');
    await expect(ui.savePdf(page)).toBeEnabled();
  });
});
