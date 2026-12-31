import { test, expect, ui, openPdf, fields, waitForCanvasRendered } from './app-fixtures.js';

/**
 * Save flow: filename + location selection.
 *
 * Chrome/Edge use the native File System Access "Save As" picker
 * (showSaveFilePicker), which chooses both folder and filename while the
 * click's user activation is fresh. app-fixtures.js replaces that picker with
 * a deterministic stub whose handle triggers a Playwright download so the rest
 * of the suite can keep asserting downloads. These tests inspect:
 *   1. the native picker contract (suggestedName, PDF type, write/close through
 *      the chosen handle, no browser download, dirty state cleared);
 *   2. cancellation of the native picker (edits/dirty preserved, no download);
 *   3. the in-app filename dialog fallback (validation, .pdf appending,
 *      same-as-source rejection, cancel, custom download filename);
 *   4. Ctrl+S opening the picker with the remembered custom name.
 */

async function editFullName(page, value) {
  await fields.fullName(page).fill(value);
}

test.describe('Save copy - filename and location options', () => {
  test('native Save As picker receives the suggested name and writes bytes through the chosen handle', async ({ page }) => {
    const downloads = [];
    page.on('download', (d) => downloads.push(d));

    await openPdf(page);
    await waitForCanvasRendered(page);
    await editFullName(page, 'Named by user');

    await page.evaluate(() => {
      const picker = window.__pdfReaderSavePicker;
      picker.handler = async (options) => {
        window.__nativePickerOptions = options;
        const chunks = [];
        return {
          name: 'My Custom Report.PDF',
          async createWritable() {
            return {
              async write(chunk) {
                chunks.push(chunk);
              },
              async close() {
                window.__writtenPdf = chunks.map((c) => Array.from(new Uint8Array(c)));
                window.__writtenBytes = chunks.reduce((n, c) => n + (c.byteLength || c.length || 0), 0);
              },
              async abort() {
                window.__writeAborted = true;
              },
            };
          },
        };
      };
    });

    await ui.savePdf(page).click();
    await expect(ui.statusMessage(page)).toContainText(/Saved a copy as “My Custom Report\.PDF”/i);
    await expect(ui.statusMessage(page)).toContainText(/location you chose/i);

    const state = await page.evaluate(() => ({
      calls: window.__pdfReaderSavePicker.calls,
      options: window.__nativePickerOptions,
      bytes: window.__writtenBytes,
      firstBytes: (window.__writtenPdf || []).flat().slice(0, 5),
      aborted: Boolean(window.__writeAborted),
    }));
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].suggestedName).toBe('qa-form-fixture-filled.pdf');
    expect(JSON.stringify(state.options)).toMatch(/application\/pdf/);
    expect(state.options.suggestedName).toBe('qa-form-fixture-filled.pdf');
    expect(state.bytes).toBeGreaterThan(15000);
    expect(state.firstBytes).toEqual([37, 80, 68, 70, 45]); // %PDF-
    expect(state.aborted).toBe(false);
    expect(downloads, 'native handle path must not trigger a browser download').toHaveLength(0);
    await expect(page.locator('#dirtyBadge')).toBeHidden();

    // Ctrl+S uses the picker again and remembers the user's chosen filename.
    await page.keyboard.press('Control+s');
    await expect.poll(async () => page.evaluate(() => window.__pdfReaderSavePicker.calls.length)).toBe(2);
    expect(await page.evaluate(() => window.__pdfReaderSavePicker.calls[1].suggestedName)).toBe('My Custom Report.PDF');
  });

  test('cancelling the native Save As picker keeps edits, dirty state and produces no download', async ({ page }) => {
    const downloads = [];
    page.on('download', (d) => downloads.push(d));
    await openPdf(page);
    await waitForCanvasRendered(page);
    await editFullName(page, 'Unsaved custom name');
    await expect(page.locator('#dirtyBadge')).toBeVisible();

    await page.evaluate(() => {
      window.__pdfReaderSavePicker.handler = async () => {
        throw new DOMException('The user aborted a request.', 'AbortError');
      };
    });
    await ui.savePdf(page).click();
    await expect.poll(async () => page.evaluate(() => window.__pdfReaderSavePicker.calls.length)).toBe(1);
    await expect(page.locator('#saveNameDialog')).not.toBeVisible();
    await expect(page.locator('#dirtyBadge')).toBeVisible();
    await expect(fields.fullName(page)).toHaveValue('Unsaved custom name');
    await expect(ui.errorMessage(page)).toBeHidden();
    expect(downloads).toHaveLength(0);
  });

  test('fallback filename dialog validates names, appends .pdf, rejects the source name, supports cancel and names the download', async ({ page }) => {
    const downloads = [];
    page.on('download', (d) => downloads.push(d));

    await openPdf(page);
    await waitForCanvasRendered(page);
    await editFullName(page, 'Dialog named');
    // Remove the native picker to force the in-app filename dialog fallback.
    await page.evaluate(() => {
      window.showSaveFilePicker = undefined;
    });

    const dialog = page.locator('#saveNameDialog');
    const input = page.locator('#saveNameInput');
    const error = page.locator('#saveNameError');

    // Cancel first: edits and dirty state must remain.
    await ui.savePdf(page).click();
    await expect(dialog).toBeVisible();
    await expect(input).toHaveValue('qa-form-fixture-filled.pdf');
    await page.locator('#cancelSaveNameBtn').click();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('#dirtyBadge')).toBeVisible();
    await expect(fields.fullName(page)).toHaveValue('Dialog named');
    expect(downloads).toHaveLength(0);

    // Validation errors keep the dialog open.
    await ui.savePdf(page).click();
    await expect(dialog).toBeVisible();
    await input.fill('   ');
    await page.locator('#confirmSaveNameBtn').click();
    await expect(error).toBeVisible();
    await expect(error).toContainText(/Enter a name/i);
    await input.fill('bad/name');
    await page.locator('#confirmSaveNameBtn').click();
    await expect(error).toContainText(/can’t contain/i);
    await input.fill('qa-form-fixture.pdf');
    await page.locator('#confirmSaveNameBtn').click();
    await expect(error).toContainText(/different name from the original/i);
    await input.fill('CON');
    await page.locator('#confirmSaveNameBtn').click();
    await expect(error).toContainText(/reserved by Windows/i);
    expect(downloads).toHaveLength(0);

    // A valid custom name without an extension gets .pdf appended.
    await input.fill('My Annual Report');
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await page.locator('#confirmSaveNameBtn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('My Annual Report.pdf');
    await expect(dialog).not.toBeVisible();
    await expect(ui.statusMessage(page)).toContainText(/Saved a copy as “My Annual Report\.pdf”/i);
    await expect(page.locator('#dirtyBadge')).toBeHidden();

    // Next save prefills the remembered custom filename.
    await ui.savePdf(page).click();
    await expect(dialog).toBeVisible();
    await expect(input).toHaveValue('My Annual Report.pdf');
    // Escape cancels without discarding the document.
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(page.locator('#app')).toHaveAttribute('data-state', 'ready');
  });
});
