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
  expectWidgetsInsideCanvas,
} from './app-fixtures.js';
import { EDITS, INITIAL } from './expected-values.js';

test.describe('Zoom in and out', () => {
  test('zooms in twice and out twice, keeping current page, edits and widget alignment', async ({ page }) => {
    await openPdf(page);
    await waitForCanvasRendered(page);
    await expectCurrentPage(page, 1);

    // Put known edits on page 1 so redraw persistence is exercised too.
    await fillPageOneEdits(page);
    await expectPageOneValues(page, EDITS);
    await expectWidgetsInsideCanvas(page, 7);

    const initialZoom = await zoomPercent(page);
    const initialStats = await canvasStats(page);
    expect(initialZoom).toBeGreaterThan(0);
    expect(initialStats.cssWidth).toBeGreaterThan(0);

    // Zoom in #1
    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page), { message: 'zoom in should raise the zoom level' }).toBeGreaterThan(initialZoom);
    const zoom1 = await zoomPercent(page);
    await expect
      .poll(async () => (await canvasStats(page)).cssWidth, { message: 'canvas should grow on zoom in' })
      .toBeGreaterThan(initialStats.cssWidth * 1.05);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);
    await expectWidgetsInsideCanvas(page, 7);
    await waitForCanvasRendered(page);
    const width1 = (await canvasStats(page)).cssWidth;

    // Zoom in #2
    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page), { message: 'second zoom in should raise zoom again' }).toBeGreaterThan(zoom1);
    const zoom2 = await zoomPercent(page);
    await expect
      .poll(async () => (await canvasStats(page)).cssWidth, { message: 'canvas should grow on second zoom in' })
      .toBeGreaterThan(width1 * 1.05);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);
    await expectWidgetsInsideCanvas(page, 7);
    await waitForCanvasRendered(page);
    const width2 = (await canvasStats(page)).cssWidth;

    // Zoom out #1
    await ui.zoomOut(page).click();
    await expect.poll(() => zoomPercent(page), { message: 'zoom out should lower zoom' }).toBeLessThan(zoom2);
    const zoom3 = await zoomPercent(page);
    await expect
      .poll(async () => (await canvasStats(page)).cssWidth, { message: 'canvas should shrink on zoom out' })
      .toBeLessThan(width2 * 0.97);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);
    await expectWidgetsInsideCanvas(page, 7);

    // Zoom out #2: should return to the starting zoom and size.
    await ui.zoomOut(page).click();
    await expect.poll(() => zoomPercent(page), { message: 'second zoom out should lower zoom again' }).toBeLessThan(zoom3);
    await expect
      .poll(() => zoomPercent(page), { message: 'two zoom-outs should return to the initial zoom level' })
      .toBeLessThanOrEqual(initialZoom + 1);
    await expect
      .poll(async () => (await canvasStats(page)).cssWidth, { message: 'two zoom-outs should restore the initial width' })
      .toBeLessThanOrEqual(initialStats.cssWidth * 1.03 + 4);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expectPageOneValues(page, EDITS);
    await expectWidgetsInsideCanvas(page, 7);
    await waitForCanvasRendered(page);

    // Current page must also survive zooming while on page 2.
    await ui.nextPage(page).click();
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expectPageTwoValues(page, INITIAL);
    await expect(fields.fullName(page)).toHaveCount(0);
    await waitForCanvasRendered(page);
    const page2Width = (await canvasStats(page)).cssWidth;
    const page2Zoom = await zoomPercent(page);

    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(page2Zoom);
    await expect.poll(async () => (await canvasStats(page)).cssWidth).toBeGreaterThan(page2Width * 1.05);
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.referenceCode(page)).toBeVisible();
    await expect(fields.newsletter(page)).toBeVisible();
    await expect(fields.fullName(page)).toHaveCount(0);
    await expectWidgetsInsideCanvas(page, 2);

    await ui.zoomOut(page).click();
    await expect.poll(() => zoomPercent(page)).toBeLessThanOrEqual(page2Zoom + 1);
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.referenceCode(page)).toBeVisible();
    await expect(fields.fullName(page)).toHaveCount(0);
  });
});
