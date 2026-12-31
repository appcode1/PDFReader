import {
  test,
  expect,
  ui,
  openScriptedPdf,
  textField,
  commitField,
  waitForCanvasRendered,
  expectScriptMessage,
  expectSinglePageSurface,
  zoomPercent,
} from './app-fixtures.js';

test.describe('Scripted PDFs - interpreter timeout', () => {
  test('interrupts an infinite loop with a timeout warning and keeps the app responsive', async ({ page }) => {
    await openScriptedPdf(page, 'timeout');
    await waitForCanvasRendered(page);

    await expect(textField(page, 'timeoutInput')).toHaveValue('idle');
    await expect(textField(page, 'afterTimeout')).toHaveValue('ready');

    const startedAt = Date.now();
    const runaway = textField(page, 'timeoutInput');
    await runaway.fill('trigger');
    // Leaving the field commits the value and runs the validate handler with
    // `while (true) { n = n + 1; }`. This must return via interpreter timeout.
    await commitField(runaway);
    await expectScriptMessage(page, /(timed?\s*out|timeout|too long|exceeded|time limit|interrupted)/i);
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs, 'timeout should be handled promptly, not hang the test').toBeLessThan(20_000);

    // The runaway field stays editable and the value is preserved.
    await expect(runaway).toBeEditable();
    await expect(runaway).toHaveValue('trigger');

    // Other controls still work: editing, zooming and rendering remain responsive.
    const other = textField(page, 'afterTimeout');
    await other.fill('still-responsive');
    await commitField(other);
    await expect(other).toHaveValue('still-responsive');

    const zoomBefore = await zoomPercent(page);
    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(zoomBefore);
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expectSinglePageSurface(page);

    // The timeout did not alter the preserved value or unlock forbidden side effects.
    await expect(textField(page, 'timeoutInput')).toHaveValue('trigger');
  });
});
