import {
  test,
  expect,
  ui,
  fields,
  openPdf,
  expectCurrentPage,
  expectSinglePageSurface,
  jumpToPage,
  canvasStats,
  waitForCanvasRendered,
} from './app-fixtures.js';
import { PAGE_COUNT, SOURCE_FILENAME } from './expected-values.js';

test.describe('Multipage rendering and navigation', () => {
  test('renders every page of the multipage fixture with matching count, fields and content', async ({ page }) => {
    await openPdf(page);
    await expectSinglePageSurface(page);

    await expect(ui.filename(page)).toHaveText(SOURCE_FILENAME);
    await expect(ui.pageTotal(page)).toHaveText(new RegExp(`of\\s+${PAGE_COUNT}\\b`, 'i'));
    await expectCurrentPage(page, 1);
    await expect(ui.prevPage(page)).toBeDisabled();
    await expect(ui.nextPage(page)).toBeEnabled();
    await expect(ui.annotationLayer(page)).toBeVisible();

    // Page 1 carries all five widget types (radio group has three buttons).
    await expect(fields.fullName(page)).toBeVisible();
    await expect(fields.subscribe(page)).toBeVisible();
    await expect(fields.contactMethod(page)).toHaveCount(3);
    await expect(fields.country(page)).toBeVisible();
    await expect(fields.interests(page)).toBeVisible();

    await waitForCanvasRendered(page);
    const page1 = await canvasStats(page);
    expect(page1.width, 'canvas backing width').toBeGreaterThan(0);
    expect(page1.height, 'canvas backing height').toBeGreaterThan(0);
    expect(page1.cssWidth, 'canvas CSS width').toBeGreaterThan(0);
    expect(page1.cssHeight, 'canvas CSS height').toBeGreaterThan(0);

    // Page 2: next page, distinct rendered content and its own fields.
    await ui.nextPage(page).click();
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.referenceCode(page)).toBeVisible();
    await expect(fields.newsletter(page)).toBeVisible();
    // Page 1's widgets must be gone from the DOM and accessibility tree on
    // page 2, not merely hidden behind the current page.
    await expect(fields.fullName(page)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: /full\s*name|fullName/i })).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('checkbox', { name: /subscribe/i })).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('radio')).toHaveCount(0);
    await expect(ui.prevPage(page)).toBeEnabled();
    await expect(ui.nextPage(page)).toBeEnabled();
    await waitForCanvasRendered(page);
    const page2 = await canvasStats(page);
    expect(page2.signature, 'page 2 should render different content from page 1').not.toBe(page1.signature);

    // Page 3: field-free last page, next disabled at the boundary.
    await ui.nextPage(page).click();
    await expectCurrentPage(page, PAGE_COUNT);
    await expectSinglePageSurface(page);
    await expect(ui.nextPage(page)).toBeDisabled();
    await expect(ui.prevPage(page)).toBeEnabled();
    // Page 3 is field-free: absent from the DOM and accessibility tree, not
    // merely hidden. Also confirm page 2's fields were unmounted.
    await expect(ui.annotationLayer(page).getByRole('textbox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('checkbox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('radio')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('combobox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).getByRole('listbox')).toHaveCount(0);
    await expect(ui.annotationLayer(page).locator('input, select, textarea')).toHaveCount(0);
    await expect(fields.referenceCode(page)).toHaveCount(0);
    await expect(fields.newsletter(page)).toHaveCount(0);
    await waitForCanvasRendered(page);
    const page3 = await canvasStats(page);
    expect(page3.signature, 'page 3 should render different content from page 1').not.toBe(page1.signature);
    expect(page3.signature, 'page 3 should render different content from page 2').not.toBe(page2.signature);

    // Previous returns to page 2 and fields are rendered again.
    await ui.prevPage(page).click();
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.referenceCode(page)).toBeVisible();
    await expect(fields.newsletter(page)).toBeVisible();
    await expect(fields.fullName(page)).toHaveCount(0);
  });

  test('supports direct page entry and rejects 0, nonnumeric and count-plus-one without moving', async ({ page }) => {
    await openPdf(page);
    await expectSinglePageSurface(page);
    await waitForCanvasRendered(page);

    await jumpToPage(page, PAGE_COUNT);
    await expectCurrentPage(page, PAGE_COUNT);
    await expectSinglePageSurface(page);
    await expect(ui.nextPage(page)).toBeDisabled();
    await waitForCanvasRendered(page);

    await jumpToPage(page, 1);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    await expect(fields.fullName(page)).toBeVisible();
    const signatureBefore = (await canvasStats(page)).signature;

    for (const invalid of ['0', 'abc', String(PAGE_COUNT + 1)]) {
      await jumpToPage(page, invalid);
      // The input is expected to revert to the current page number; the page
      // content must stay on page 1 and nothing may be left in an error state.
      await expect(ui.pageInput(page), `entry "${invalid}" should be rejected`).toHaveValue('1');
      await expectSinglePageSurface(page);
      await expect(fields.fullName(page)).toBeVisible();
      await expect(ui.pageTotal(page)).toHaveText(new RegExp(`of\\s+${PAGE_COUNT}\\b`, 'i'));
      const signatureAfter = (await canvasStats(page)).signature;
      expect(signatureAfter, `entry "${invalid}" must not change the rendered page`).toBe(signatureBefore);
    }

    // Still usable after invalid attempts.
    await jumpToPage(page, 2);
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    await expect(fields.referenceCode(page)).toBeVisible();
    await expect(fields.fullName(page)).toHaveCount(0);
  });
});
