import {
  test,
  expect,
  ui,
  fields,
  openPdf,
  expectCurrentPage,
  expectSinglePageSurface,
  canvasStats,
  waitForCanvasRendered,
  zoomPercent,
  expectPageOneValues,
  expectPageTwoValues,
  fillPageOneEdits,
  selectedValues,
  checkedRadioCount,
} from './app-fixtures.js';
import { EDITS, INITIAL } from './expected-values.js';

test.describe('Filling all five field types', () => {
  test('edits text, checkbox, radio, dropdown and list, keeping state across pages and zoom redraws', async ({ page }) => {
    await openPdf(page);
    await expectSinglePageSurface(page);
    await waitForCanvasRendered(page);

    // Fixture defaults are shown in every control.
    await expectPageOneValues(page, INITIAL);

    // Edit all five field types on page 1.
    await fields.fullName(page).fill(EDITS.fullName);
    await fields.subscribe(page).check();
    await fields.email(page).check();
    await expect(fields.email(page)).toBeChecked();
    await expect(fields.phone(page)).not.toBeChecked();
    await expect(fields.post(page)).not.toBeChecked();
    expect(await checkedRadioCount(page), 'only one radio may be selected').toBe(1);
    await fields.country(page).selectOption({ label: EDITS.country });
    await fields.interests(page).selectOption(EDITS.interests.map((value) => ({ label: value })));
    expect(await selectedValues(fields.interests(page))).toEqual([...EDITS.interests].sort());
    await expectPageOneValues(page, EDITS);

    // Page 2 defaults, then edits.
    await ui.nextPage(page).click();
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.fullName(page)).toHaveCount(0);
    await expectPageTwoValues(page, INITIAL);
    await fields.referenceCode(page).fill(EDITS.referenceCode);
    await fields.newsletter(page).uncheck();
    await expectPageTwoValues(page, EDITS);

    // Visit field-free page 3, then come back: edits survive page changes.
    await ui.nextPage(page).click();
    await expectCurrentPage(page, 3);
    await expectSinglePageSurface(page);
    await expect(ui.annotationLayer(page).locator('input, select, textarea')).toHaveCount(0);
    await waitForCanvasRendered(page);
    await ui.prevPage(page).click();
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.fullName(page)).toHaveCount(0);
    await expectPageTwoValues(page, EDITS);
    await ui.prevPage(page).click();
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);

    // Zoom redraws must keep every page 1 value and the single radio selection.
    const zoomBefore = await zoomPercent(page);
    const widthBefore = (await canvasStats(page)).cssWidth;
    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(zoomBefore);
    await expect.poll(async () => (await canvasStats(page)).cssWidth).toBeGreaterThan(widthBefore * 1.05);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);
    await ui.zoomOut(page).click();
    await expect.poll(() => zoomPercent(page)).toBeLessThanOrEqual(zoomBefore + 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);

    // Page 2 values survive the same zoom redraws when revisited.
    await ui.nextPage(page).click();
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.fullName(page)).toHaveCount(0);
    await expectPageTwoValues(page, EDITS);
  });
});
