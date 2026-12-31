import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, ui, APP_URL } from './app-fixtures.js';
import { sha256 } from './pdf-inspect.js';

/**
 * Regression tests for official XFA forms that are encrypted with an empty
 * user password (permission-protected). PDF.js decrypts them automatically and
 * can save an incrementally-updated copy while preserving the Standard
 * encryption. PDFReader opens, renders, navigates, edits, saves and reopens
 * these forms; saving is enabled only when the encrypted persistence preflight
 * proves that edits survive a save/reopen round trip.
 *
 * The sample PDFs live in the workspace's pdf-files/ folder:
 *   - imm0008e.pdf: 6-page pure XFA form, encrypted, certification signature
 *     allows form filling (DocMDP P=2)
 *   - cit0002e.pdf: 8-page pure XFA form, encrypted
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILES_DIR = path.resolve(__dirname, '..', '..', 'pdf-files');

function visibleControls(page) {
  return page.locator('[data-testid="annotation-layer"] input:visible, [data-testid="annotation-layer"] textarea:visible, [data-testid="annotation-layer"] select:visible');
}

async function openFile(page, fileName) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await ui.fileInput(page).setInputFiles(path.join(FILES_DIR, fileName));
  await expect(ui.filename(page)).toHaveText(fileName, { timeout: 30_000 });
  await expect(page.locator('#app')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await expect(ui.errorMessage(page)).toBeHidden();
  await expect(ui.pdfCanvas(page)).toBeVisible();
  await expect(ui.annotationLayer(page)).toHaveCount(1);
}

async function saveCopy(page, testInfo, name) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await ui.savePdf(page).click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  const suggested = download.suggestedFilename();
  expect(suggested).toMatch(/\.pdf$/i);
  const savedPath = testInfo.outputPath('downloads', name);
  mkdirSync(path.dirname(savedPath), { recursive: true });
  await download.saveAs(savedPath);
  return { suggested, savedPath, bytes: readFileSync(savedPath) };
}

test.describe('Encrypted (empty-user-password) XFA forms', () => {
  test('imm0008e.pdf opens, edits, saves an encrypted copy and reopens with persisted values', async ({ page, browser }, testInfo) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const sourcePath = path.join(FILES_DIR, 'imm0008e.pdf');
    const sourceHashBefore = sha256(readFileSync(sourcePath));

    await openFile(page, 'imm0008e.pdf');
    await expect(ui.pageTotal(page)).toHaveText(/of\s+6\b/i);
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expect.poll(async () => visibleControls(page).count()).toBeGreaterThan(40);
    await expect(ui.savePdf(page)).toBeEnabled();

    const layer = ui.annotationLayer(page);
    const layerText = (await layer.innerText()).replace(/\s+/g, ' ');
    expect(layerText).toMatch(/GENERIC APPLICATION FORM FOR CANADA|APPLICATION DETAILS/i);

    // Edit textareas and a dropdown; edits survive navigation.
    const textareas = layer.locator('textarea:visible');
    let familyIndex = -1;
    let givenIndex = -1;
    for (let i = 0; i < (await textareas.count()); i += 1) {
      const aria = (await textareas.nth(i).getAttribute('aria-label')) || '';
      if (familyIndex < 0 && /Family name/i.test(aria)) familyIndex = i;
      if (givenIndex < 0 && /Given name/i.test(aria)) givenIndex = i;
    }
    expect(familyIndex, 'family name textarea').toBeGreaterThanOrEqual(0);
    expect(givenIndex, 'given name textarea').toBeGreaterThanOrEqual(0);
    await textareas.nth(familyIndex).fill('POCFAMILY');
    await textareas.nth(givenIndex).fill('POCGIVEN');
    const program = layer.getByRole('combobox', { name: /Question 1.*program under which/i });
    await program.selectOption({ label: 'Family' });
    const programValue = await program.inputValue();

    await ui.nextPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('2');
    await expect.poll(async () => visibleControls(page).count()).toBeGreaterThan(20);
    await ui.prevPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expect(textareas.nth(familyIndex)).toHaveValue('POCFAMILY');
    await expect(textareas.nth(givenIndex)).toHaveValue('POCGIVEN');
    await expect(layer.getByRole('combobox', { name: /Question 1.*program under which/i })).toHaveValue(programValue);

    // Certification signature warning (form filling permitted; validity not assessed).
    const notice = ui.scriptMessage(page);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(/certification signature/i);
    await expect(notice).toContainText(/signature validity is not assessed/i);

    const { suggested, savedPath, bytes } = await saveCopy(page, testInfo, 'imm0008e-filled.pdf');
    expect(suggested).not.toBe('imm0008e.pdf');
    await expect(ui.statusMessage(page)).toContainText(/Saved a copy/i);
    expect(sha256(readFileSync(sourcePath))).toBe(sourceHashBefore);

    // Saved copy keeps encryption (no plaintext edits) and has XFA data.
    const rawLatin1 = bytes.toString('latin1');
    expect(rawLatin1).toContain('/Encrypt');
    expect(rawLatin1).not.toContain('POCFAMILY');
    expect(rawLatin1).not.toContain('POCGIVEN');

    // Reopen the saved copy in a fresh browser context and verify persisted edits.
    const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    const freshPage = await fresh.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await freshPage.getByTestId('file-input').setInputFiles(savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggested), { timeout: 30_000 });
      await expect(freshPage.getByTestId('page-total')).toHaveText(/of\s+6\b/i);
      await expect(freshPage.locator('#app')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
      await expect(freshPage.getByTestId('save-pdf')).toBeEnabled();
      const freshLayer = freshPage.getByTestId('annotation-layer');
      const freshTextareas = freshLayer.locator('textarea:visible');
      let rf = -1;
      let rg = -1;
      for (let i = 0; i < (await freshTextareas.count()); i += 1) {
        const aria = (await freshTextareas.nth(i).getAttribute('aria-label')) || '';
        if (rf < 0 && /Family name/i.test(aria)) rf = i;
        if (rg < 0 && /Given name/i.test(aria)) rg = i;
      }
      await expect(freshTextareas.nth(rf)).toHaveValue('POCFAMILY');
      await expect(freshTextareas.nth(rg)).toHaveValue('POCGIVEN');
      await expect(freshLayer.getByRole('combobox', { name: /Question 1.*program under which/i })).toHaveValue(programValue);
      // The reopened copy is still editable.
      await freshTextareas.nth(rf).fill('POCFAMILY2');
      await expect(freshTextareas.nth(rf)).toHaveValue('POCFAMILY2');
      await expect(ui.statusMessage(freshPage)).toContainText(/Unsaved edits/i);
    } finally {
      await fresh.close();
    }
    expect(errors).toEqual([]);
  });

  test('cit0002e.pdf opens, edits, saves an encrypted copy and reopens with persisted values', async ({ page, browser }, testInfo) => {
    const sourcePath = path.join(FILES_DIR, 'cit0002e.pdf');
    const sourceHashBefore = sha256(readFileSync(sourcePath));

    await openFile(page, 'cit0002e.pdf');
    await expect(ui.pageTotal(page)).toHaveText(/of\s+8\b/i);
    await expect.poll(async () => visibleControls(page).count()).toBeGreaterThan(10);
    await expect(ui.savePdf(page)).toBeEnabled();

    const layer = ui.annotationLayer(page);
    const layerText = (await layer.innerText()).replace(/\s+/g, ' ');
    expect(layerText).toMatch(/APPLICATION FOR CANADIAN CITIZENSHIP/i);

    const familyName = layer.getByRole('textbox', { name: /Family name/i }).first();
    await familyName.fill('ENCRYPTED SAVE TEST');
    const language = layer.getByRole('combobox', { name: /language would you like to receive service/i });
    await language.selectOption({ index: 1 });
    const languageValue = await language.inputValue();

    await ui.nextPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('2');
    await expect(ui.pdfCanvas(page)).toBeVisible();
    await ui.prevPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expect(layer.getByRole('textbox', { name: /Family name/i }).first()).toHaveValue('ENCRYPTED SAVE TEST');
    await expect(layer.getByRole('combobox', { name: /language would you like to receive service/i })).toHaveValue(languageValue);

    const { suggested, savedPath, bytes } = await saveCopy(page, testInfo, 'cit0002e-filled.pdf');
    expect(suggested).not.toBe('cit0002e.pdf');
    await expect(ui.statusMessage(page)).toContainText(/Saved a copy/i);
    expect(sha256(readFileSync(sourcePath))).toBe(sourceHashBefore);
    const rawLatin1 = bytes.toString('latin1');
    expect(rawLatin1).toContain('/Encrypt');
    expect(rawLatin1).not.toContain('ENCRYPTED SAVE TEST');

    const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    const freshPage = await fresh.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await freshPage.getByTestId('file-input').setInputFiles(savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggested), { timeout: 30_000 });
      await expect(freshPage.getByTestId('page-total')).toHaveText(/of\s+8\b/i);
      await expect(freshPage.locator('#app')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
      await expect(freshPage.getByTestId('save-pdf')).toBeEnabled();
      const freshLayer = freshPage.getByTestId('annotation-layer');
      await expect(freshLayer.getByRole('textbox', { name: /Family name/i }).first()).toHaveValue('ENCRYPTED SAVE TEST');
      await expect(freshLayer.getByRole('combobox', { name: /language would you like to receive service/i })).toHaveValue(languageValue);
    } finally {
      await fresh.close();
    }
  });
});
