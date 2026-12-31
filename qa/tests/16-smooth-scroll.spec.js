/**
 * Spec A14 - Acrobat-style wheel / trackpad page navigation
 * (docs/spec.md A14, including the momentum-tail and immediate-reversal
 * addendum).
 *
 * Conventions follow qa/tests/11-boundary-limits.spec.js and
 * qa/tests/12-xfa.spec.js: app-fixtures helpers, expect() polling instead of
 * fixed sleeps, and the single-current-page release contract
 * (expectSinglePageSurface).
 *
 * Determinism notes (no assertions on animation frames, no blind sleeps):
 *  - One "deliberate gesture" is a single mouse.wheel over #viewerRegion with
 *    |deltaY| = 120 normalised units (src/main.js WHEEL_TURN_THRESHOLD is 40,
 *    WHEEL_LINE_UNITS converts deltaMode 1 to pixels; these events are
 *    deltaMode 0 so 120 units is one deliberate gesture).
 *  - src/main.js ends a gesture after 150 ms of wheel silence
 *    (WHEEL_GESTURE_GAP_MS) and flushes a pending reversal 60 ms after render
 *    (WHEEL_FLUSH_DELAY_MS). Every helper measures those windows with the
 *    in-page performance.now() clock starting at the dispatch, so the next
 *    gesture always starts with lockDir/prevLockDir released.
 *  - A page change is awaited through the page-number input, which
 *    src/main.js updates only after its awaited goToPage() flow resolves, plus
 *    the single-page surface contract and the painted-canvas check.
 *  - Every assignment to the page-number input is recorded by hooking
 *    HTMLInputElement.prototype.value for that element, so "exactly one page
 *    per gesture / no skipped or stuck pages" is asserted from the exact value
 *    sequence rather than from timing.
 *  - Momentum bursts and immediate reversals are dispatched as synthetic
 *    WheelEvents inside one page task: the gap between two CDP round trips is
 *    not guaranteed to stay below the 150 ms gesture gap, so it cannot express
 *    "immediately" deterministically. A deliberate gesture still uses the real
 *    mouse.wheel input path.
 */
import {
  test,
  expect,
  ui,
  fields,
  openPdf,
  expectCurrentPage,
  expectSinglePageSurface,
  waitForCanvasRendered,
  zoomPercent,
  enterText,
  commitField,
} from './app-fixtures.js';
import { PAGE_COUNT } from './expected-values.js';
import {
  SAMPLE_FILES,
  openSamplePdf,
  expectSingleXfaPageSurface,
  findXfaControl,
} from './xfa-helpers.js';

/** One deliberate wheel gesture in normalised delta units. */
const WHEEL = 120;
/** src/main.js: wheel silence that ends the current gesture. */
const GESTURE_GAP_MS = 150;
/** src/main.js: post-render flush delay for a pending reversal. */
const FLUSH_DELAY_MS = 60;
/** Minimum vertical overflow that makes the page clearly taller than the viewer. */
const ZOOM_OVERFLOW_PX = 300;

/* ----------------------------- shared helpers ----------------------------- */

async function viewerMetrics(page) {
  return page.evaluate(() => {
    const region = document.getElementById('viewerRegion');
    return {
      overflow: region.scrollHeight - region.clientHeight,
      scrollTop: region.scrollTop,
    };
  });
}

/** Wait until the fitted page no longer overflows the viewer vertically. */
async function expectFitted(page) {
  await expect
    .poll(async () => (await viewerMetrics(page)).overflow, {
      timeout: 20_000,
      message: 'the fitted page should not overflow the viewer vertically',
    })
    .toBeLessThanOrEqual(1);
}

/** In-page clock reading, used as the start of a measured wait. */
async function pageNow(page) {
  return page.evaluate(() => performance.now());
}

/** Wait until at least minMs have passed on the in-page clock since `since`. */
async function waitPageTime(page, since, minMs) {
  await page.waitForFunction(
    ({ sinceMs, min }) => performance.now() - sinceMs >= min,
    { sinceMs: since, min: minMs },
    { timeout: 20_000 },
  );
}

/** The gesture-gap window that releases the wheel locks before the next gesture. */
async function waitGestureGap(page, dispatchedAt) {
  await waitPageTime(page, dispatchedAt, GESTURE_GAP_MS + 30);
}

/**
 * A point inside #viewerRegion that is not over a self-scrolling control, so a
 * wheel there reaches the viewer's own handler.
 */
async function viewerWheelPoint(page) {
  const point = await page.evaluate(() => {
    const region = document.getElementById('viewerRegion');
    const rect = region.getBoundingClientRect();
    const blocked = 'textarea, select, [role="listbox"], input, button, a[href], [contenteditable="true"]';
    for (let fy = 0.1; fy <= 0.9; fy += 0.1) {
      for (let fx = 0.1; fx <= 0.9; fx += 0.1) {
        const x = Math.round(rect.left + rect.width * fx);
        const y = Math.round(rect.top + rect.height * fy);
        const el = document.elementFromPoint(x, y);
        if (!el || !region.contains(el) || el.closest(blocked)) continue;
        return { x, y, hit: `${el.tagName}.${String(el.className || '').slice(0, 40)}` };
      }
    }
    return null;
  });
  expect(point, 'the viewer region should expose a wheel point that is not a form control').not.toBeNull();
  return point;
}

/** Move the mouse over `point` and dispatch one wheel event; returns the dispatch time. */
async function wheelOver(page, point, deltaY) {
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, deltaY);
  return pageNow(page);
}

/** One native wheel plus a short measured settle so the scroll position lands. */
async function wheelNative(page, point, deltaY) {
  const dispatchedAt = await wheelOver(page, point, deltaY);
  await waitPageTime(page, dispatchedAt, 40); // below the 150 ms gesture gap
  return dispatchedAt;
}

/**
 * One deliberate wheel gesture that turns the page: asserts the awaited
 * goToPage() result through the page-number input, the single-page surface and
 * the painted canvas, then waits out the gesture gap so the next gesture is
 * fresh.
 */
async function wheelGesture(page, point, deltaY, { expectPage, total = PAGE_COUNT, animation } = {}) {
  const dispatchedAt = await wheelOver(page, point, deltaY);
  if (animation) await assertWheelAnimation(page, animation);
  if (expectPage !== undefined) {
    await expectCurrentPage(page, expectPage, total);
    await expectSinglePageSurface(page);
    await waitForCanvasRendered(page);
  }
  await waitGestureGap(page, dispatchedAt);
}

/**
 * One deliberate wheel that must NOT change the page. Waits the gesture gap,
 * the flush delay and a render margin, so a wrongly started turn would have
 * started and completed inside the observation window.
 */
async function wheelNoop(page, point, deltaY, { expectedPage = 1, total = PAGE_COUNT } = {}) {
  const dispatchedAt = await wheelOver(page, point, deltaY);
  await waitPageTime(page, dispatchedAt, GESTURE_GAP_MS + FLUSH_DELAY_MS + 500);
  await expectCurrentPage(page, expectedPage, total);
  await expectSinglePageSurface(page);
}

/** The .wheel-turn marker and the computed page animation at turn start. */
async function assertWheelAnimation(page, expected) {
  const state = await page.evaluate(() => {
    const viewer = document.getElementById('viewer');
    const pageEl = document.querySelector('#viewer .pdf-page');
    return {
      turning: Boolean(viewer && viewer.classList.contains('wheel-turn')),
      animationName: pageEl ? getComputedStyle(pageEl).animationName : null,
    };
  });
  expect(state.turning, 'a wheel turn should mark #viewer with .wheel-turn').toBe(true);
  if (expected === 'none') {
    expect(state.animationName, 'reduced motion must disable the wheel page-turn animation').toBe('none');
  }
}

/**
 * Record every assignment to the page-number input (exact, not sampled).
 * Consecutive assignments of the same value are collapsed: src/main.js writes
 * the input from both goToPage() and syncControls() for one page change, so the
 * history is the sequence of page values the user can actually see.
 */
async function installPageHistory(page) {
  await page.evaluate(() => {
    const input = document.querySelector('[data-testid="page-input"]');
    if (!input) throw new Error('page-input was not found');
    if (!window.__pageHistoryInstalled) {
      window.__pageHistoryInstalled = true;
      const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      Object.defineProperty(window.HTMLInputElement.prototype, 'value', {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() {
          return descriptor.get.call(this);
        },
        set(value) {
          if (this && this.getAttribute && this.getAttribute('data-testid') === 'page-input') {
            const next = String(value);
            const history = window.__pageHistory;
            if (history[history.length - 1] !== next) history.push(next);
          }
          descriptor.set.call(this, value);
        },
      });
    }
    window.__pageHistory = [input.value];
  });
}

async function pageHistory(page) {
  return page.evaluate(() => window.__pageHistory);
}

/** Zoom in until the current page is clearly taller than the viewer. */
async function zoomTallerThanViewer(page, minOverflow = ZOOM_OVERFLOW_PX) {
  for (let step = 0; step < 5; step += 1) {
    const before = await zoomPercent(page);
    const canvasBefore = await ui.pdfCanvas(page).boundingBox();
    expect(canvasBefore, 'pdf-canvas should have a bounding box').not.toBeNull();
    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(before);
    // The canvas box only grows once the zoomed re-render has landed.
    await expect
      .poll(
        async () => {
          const box = await ui.pdfCanvas(page).boundingBox();
          return box ? box.height : 0;
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(canvasBefore.height);
    const overflow = (await viewerMetrics(page)).overflow;
    if (overflow >= minOverflow) return overflow;
  }
  throw new Error(`the page never became taller than the viewer (overflow stayed below ${minOverflow}px)`);
}

/* --------------------------------- tests --------------------------------- */

test.describe('A14 smooth wheel/trackpad page navigation (docs/spec.md A14)', () => {
  test('fit-to-window: one page per deliberate wheel gesture, no-ops at both ends', async ({ page }) => {
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);
    const point = await viewerWheelPoint(page);

    // Wheel-down advances exactly one page per gesture until the last page.
    await wheelGesture(page, point, WHEEL, { expectPage: 2 });
    await wheelGesture(page, point, WHEEL, { expectPage: 3 });

    // Further wheel-down at the last page is a no-op.
    await wheelNoop(page, point, WHEEL, { expectedPage: 3 });

    // Wheel-up steps back one page at a time to page 1.
    await wheelGesture(page, point, -WHEEL, { expectPage: 2 });
    await wheelGesture(page, point, -WHEEL, { expectPage: 1 });

    // Wheel-up at page 1 is a no-op.
    await wheelNoop(page, point, -WHEEL, { expectedPage: 1 });

    expect(
      await pageHistory(page),
      'exactly one page per gesture, no skipped, repeated or stuck pages',
    ).toEqual(['1', '2', '3', '2', '1']);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
  });

  test('zoomed taller-than-viewer page scrolls inside the page and turns only at the edge', async ({ page }) => {
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);

    const overflow = await zoomTallerThanViewer(page);
    expect(overflow, 'the page should be taller than the viewer after zooming in').toBeGreaterThanOrEqual(
      ZOOM_OVERFLOW_PX,
    );
    const point = await viewerWheelPoint(page);

    // A mid-page wheel scrolls within the page and does not turn it.
    await wheelNative(page, point, WHEEL);
    const scrolled = await viewerMetrics(page);
    expect(scrolled.scrollTop, 'a wheel below the top edge should scroll inside the page').toBeGreaterThan(0);
    expect(scrolled.scrollTop, 'one gesture must not reach the bottom edge from the top').toBeLessThan(
      scrolled.overflow,
    );
    expect(await pageHistory(page), 'a mid-page wheel must not turn the page').toEqual(['1']);

    // Scroll on to the bottom edge, still without turning the page.
    let guard = 0;
    let metrics = await viewerMetrics(page);
    while (metrics.overflow - metrics.scrollTop > 1 && guard < 40) {
      await wheelNative(page, point, 200);
      metrics = await viewerMetrics(page);
      guard += 1;
    }
    expect(metrics.overflow - metrics.scrollTop, 'the scroll should reach the bottom edge').toBeLessThanOrEqual(1);
    expect(await pageHistory(page), 'scrolling inside the page must not turn it').toEqual(['1']);

    // One deliberate gesture at the bottom edge turns exactly one page.
    await wheelGesture(page, point, WHEEL, { expectPage: 2 });
    await expect
      .poll(async () => (await viewerMetrics(page)).scrollTop, { message: 'the new page should start at the top' })
      .toBe(0);

    // Scrolling down inside page 2, then wheel-up mid-page: scrolls back only.
    await wheelNative(page, point, 200);
    await wheelNative(page, point, 200);
    const downAgain = await viewerMetrics(page);
    expect(downAgain.scrollTop, 'the page should be scrolled down again').toBeGreaterThan(0);
    await wheelNative(page, point, -WHEEL);
    const upMid = await viewerMetrics(page);
    expect(upMid.scrollTop, 'wheel-up below the top edge should scroll back inside the page').toBeLessThan(
      downAgain.scrollTop,
    );
    expect(upMid.scrollTop, 'the wheel-up should not have jumped to the top edge').toBeGreaterThan(0);
    expect(await pageHistory(page), 'a mid-page wheel-up must not turn the page').toEqual(['1', '2']);

    // Scroll back to the top edge, then one deliberate wheel-up turns back.
    guard = 0;
    metrics = await viewerMetrics(page);
    while (metrics.scrollTop > 1 && guard < 40) {
      await wheelNative(page, point, -200);
      metrics = await viewerMetrics(page);
      guard += 1;
    }
    expect(metrics.scrollTop, 'the scroll should reach the top edge').toBeLessThanOrEqual(1);
    expect(await pageHistory(page), 'still exactly one turned page').toEqual(['1', '2']);
    await wheelGesture(page, point, -WHEEL, { expectPage: 1 });

    expect(await pageHistory(page), 'exactly one page per edge gesture').toEqual(['1', '2', '1']);
    await expectSinglePageSurface(page);
  });

  test('a page-1 edit and its dirty state survive a wheel turn to page 2 and back', async ({ page }) => {
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);
    const point = await viewerWheelPoint(page);

    const nameField = fields.fullName(page);
    await enterText(nameField, 'Wheel A14');
    await commitField(nameField);
    await expect(nameField).toHaveValue('Wheel A14');
    await expect(page.locator('#dirtyBadge'), 'the edit should mark the document dirty').toBeVisible();

    await wheelGesture(page, point, WHEEL, { expectPage: 2 });
    await wheelGesture(page, point, -WHEEL, { expectPage: 1 });

    await expect(fields.fullName(page), 'the edit should survive the round trip').toHaveValue('Wheel A14');
    await expect(page.locator('#dirtyBadge'), 'the dirty state should survive the round trip').toBeVisible();
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    expect(await pageHistory(page)).toEqual(['1', '2', '1']);
  });

  test('self-scrolling controls keep the page: list box, XFA text area, page-number input', async ({ page }) => {
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);

    // (a) Wheeling over the list box scrolls (or does nothing to) that control
    // and must not turn the page.
    const listBox = fields.interests(page);
    await expect(listBox).toBeVisible();
    const listBoxBox = await listBox.boundingBox();
    expect(listBoxBox, 'the list box should have a bounding box').not.toBeNull();
    await wheelNoop(page, { x: Math.round(listBoxBox.x + listBoxBox.width / 2), y: Math.round(listBoxBox.y + listBoxBox.height / 2) }, WHEEL, {
      expectedPage: 1,
    });
    expect(await pageHistory(page), 'wheeling over the list box must not turn the page').toEqual(['1']);

    // (b) Wheeling over the page-number input must not turn the page either.
    const pageInputBox = await ui.pageInput(page).boundingBox();
    expect(pageInputBox, 'the page-number input should have a bounding box').not.toBeNull();
    await wheelNoop(
      page,
      { x: Math.round(pageInputBox.x + pageInputBox.width / 2), y: Math.round(pageInputBox.y + pageInputBox.height / 2) },
      WHEEL,
      { expectedPage: 1 },
    );
    expect(await pageHistory(page), 'wheeling over the page-number input must not turn the page').toEqual(['1']);

    // (c) On a pure dynamic XFA page, wheeling over the multiline text area
    // scrolls that control (or does nothing) and must not turn the page.
    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    await expectSingleXfaPageSurface(page); // XFA content lives in the XfaLayer, the canvas stays blank
    await installPageHistory(page); // restart the page-value history for the new document
    expect(await pageHistory(page)).toEqual(['1']);
    const family = await findXfaControl(page, { tag: 'textarea', name: /Family Name/i, value: 'Euler' });
    await expect(family.locator, 'the XFA multiline text area should be visible').toBeVisible();
    const areaBox = await family.locator.boundingBox();
    expect(areaBox, 'the XFA text area should have a bounding box').not.toBeNull();
    await wheelNoop(
      page,
      { x: Math.round(areaBox.x + areaBox.width / 2), y: Math.round(areaBox.y + areaBox.height / 2) },
      -WHEEL,
      { expectedPage: 1, total: 7 },
    );
    await expectCurrentPage(page, 1, 7);
    await expectSingleXfaPageSurface(page);
    expect(await pageHistory(page), 'wheeling over the XFA text area must not turn the page').toEqual(['1']);
  });

  test('reduced motion: wheel page turning still works without the page-turn animation', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);
    expect(
      await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches),
      'the reduced-motion media query should be emulated',
    ).toBe(true);
    const point = await viewerWheelPoint(page);

    await wheelGesture(page, point, WHEEL, { expectPage: 2, animation: 'none' });
    await wheelGesture(page, point, -WHEEL, { expectPage: 1, animation: 'none' });

    expect(await pageHistory(page), 'one page per gesture under reduced motion').toEqual(['1', '2', '1']);
    await expectSinglePageSurface(page);
  });

  test('momentum tail after render: a decaying burst turns exactly one page', async ({ page }) => {
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);

    // One opening wheel, then a decaying same-sign tail fired every 40 ms
    // (well inside the 150 ms gesture gap) that keeps going until it has fired
    // at least twice with the page change already rendered, so residual
    // momentum provably continues past the completed turn.
    await page.evaluate(() => {
      const region = document.getElementById('viewerRegion');
      const pageValue = () => document.querySelector('[data-testid="page-input"]').value;
      const fire = (deltaY) =>
        region.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode: 0, bubbles: true, cancelable: true }));
      const deltas = [110, 100, 90, 80, 70, 60, 50, 45, 40, 35, 30, 25, 20];
      window.__momentum = { fired: 0, afterRender: 0, pages: [], done: false };
      fire(120); // deliberate opening gesture: starts the turn to page 2
      const step = () => {
        const value = pageValue();
        window.__momentum.pages.push(value);
        fire(deltas[Math.min(window.__momentum.fired, deltas.length - 1)]);
        window.__momentum.fired += 1;
        if (value === '2') window.__momentum.afterRender += 1;
        const keepGoing =
          window.__momentum.fired < 60 && (window.__momentum.afterRender < 2 || window.__momentum.fired < 6);
        if (keepGoing) window.__momentum.timer = setTimeout(step, 40);
        else window.__momentum.done = true;
      };
      window.__momentum.timer = setTimeout(step, 40);
    });

    await expectCurrentPage(page, 2);
    await page.waitForFunction(() => window.__momentum && window.__momentum.done, null, { timeout: 30_000 });
    const momentum = await page.evaluate(() => window.__momentum);
    expect(momentum.fired, 'the decaying tail should have fired repeatedly').toBeGreaterThanOrEqual(6);
    expect(
      momentum.afterRender,
      'the momentum tail must continue past the completed page change',
    ).toBeGreaterThanOrEqual(2);
    expect(
      momentum.pages.filter((value) => value !== '1' && value !== '2'),
      'no wheel of the tail may ever show another page',
    ).toEqual([]);

    // Let the gesture gap and the flush window expire: no second turn may follow.
    await waitPageTime(page, await pageNow(page), GESTURE_GAP_MS + FLUSH_DELAY_MS + 400);
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    expect(await pageHistory(page), 'exactly one page was turned; no skipped pages from residual momentum').toEqual([
      '1',
      '2',
    ]);
  });

  test('immediate direction reversal turns exactly one page back, in both directions', async ({ page }) => {
    await openPdf(page);
    await expectFitted(page);
    await waitForCanvasRendered(page);
    await installPageHistory(page);
    const point = await viewerWheelPoint(page);

    const burst = (first, second) =>
      page.evaluate(
        ({ down, up }) => {
          const region = document.getElementById('viewerRegion');
          const fire = (deltaY) =>
            region.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode: 0, bubbles: true, cancelable: true }));
          window.__reversal = { fired: 0 };
          fire(down); // deliberate turn in the first direction
          fire(up); // immediate reversal, accumulated while that turn renders
          // Residual same-sign tail of the opening gesture: it must never
          // double-step, whether it lands before or after both turns.
          [100, 80, 60].forEach((delay, index) => {
            setTimeout(() => {
              fire(down * (1 - index * 0.2));
              window.__reversal.fired += 1;
            }, delay);
          });
        },
        { down: first, up: second },
      );

    // down then immediately up: 1 -> 2 -> 1
    await burst(WHEEL, -WHEEL);
    await expect
      .poll(() => pageHistory(page), {
        timeout: 20_000,
        message: 'down-then-up must turn to page 2 and immediately back to page 1',
      })
      .toEqual(['1', '2', '1']);
    await waitPageTime(page, await pageNow(page), GESTURE_GAP_MS + FLUSH_DELAY_MS + 400);
    await expectCurrentPage(page, 1);
    await expectSinglePageSurface(page);
    expect(await pageHistory(page), 'exactly two turns, no skipped or stuck pages').toEqual(['1', '2', '1']);

    // the reverse sequence: up from page 2, then immediately down: 2 -> 1 -> 2
    await wheelGesture(page, point, WHEEL, { expectPage: 2 });
    await burst(-WHEEL, WHEEL);
    await expect
      .poll(() => pageHistory(page), {
        timeout: 20_000,
        message: 'up-then-down must turn to page 1 and immediately back to page 2',
      })
      .toEqual(['1', '2', '1', '2', '1', '2']);
    await waitPageTime(page, await pageNow(page), GESTURE_GAP_MS + FLUSH_DELAY_MS + 400);
    await expectCurrentPage(page, 2);
    await expectSinglePageSurface(page);
    expect(await pageHistory(page), 'each reversal turned exactly one page back').toEqual([
      '1',
      '2',
      '1',
      '2',
      '1',
      '2',
    ]);
  });
});
