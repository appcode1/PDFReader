/** Design probe for qa/tests/16-smooth-scroll.spec.js (not part of the suite). */
import { chromium } from 'playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4173/';
const FIXTURE = path.resolve(__dirname, '..', '..', 'fixtures', 'generated', 'qa-form-fixture.pdf');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
await page.getByTestId('file-input').setInputFiles(FIXTURE);
await page.getByTestId('page-total').waitFor();
await page.waitForFunction(() => /of\s+3\b/.test(document.querySelector('[data-testid="page-total"]').textContent));

const probe = () =>
  page.evaluate(() => {
    const r = document.getElementById('viewerRegion');
    const rect = r.getBoundingClientRect();
    return {
      overflow: r.scrollHeight - r.clientHeight,
      scrollTop: r.scrollTop,
      scrollHeight: r.scrollHeight,
      clientHeight: r.clientHeight,
      rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
      page: document.querySelector('[data-testid="page-input"]').value,
      zoom: document.querySelector('[data-testid="zoom-level"]').textContent,
    };
  });

console.log('fit:', JSON.stringify(await probe()));

// find a wheel point that is not over a form control
const point = await page.evaluate(() => {
  const region = document.getElementById('viewerRegion');
  const rect = region.getBoundingClientRect();
  const blocked = 'textarea, select, [role="listbox"], input, button, a[href]';
  const out = [];
  for (let fy = 0.05; fy <= 0.95; fy += 0.1) {
    for (let fx = 0.05; fx <= 0.95; fx += 0.1) {
      const x = rect.left + rect.width * fx;
      const y = rect.top + rect.height * fy;
      const el = document.elementFromPoint(x, y);
      if (!el || !region.contains(el) || el.closest(blocked)) continue;
      out.push({ x: Math.round(x), y: Math.round(y), tag: el.tagName, cls: el.className && String(el.className).slice(0, 40) });
    }
  }
  return out.slice(0, 8);
});
console.log('points:', JSON.stringify(point, null, 1));
const p = point[0];

await page.mouse.move(p.x, p.y);
await page.mouse.wheel(0, 120);
await page.waitForTimeout(500);
console.log('after wheel-down at fit:', JSON.stringify(await probe()));

await page.mouse.wheel(0, 120);
await page.waitForTimeout(500);
console.log('after 2nd wheel-down:', JSON.stringify(await probe()));

await page.mouse.wheel(0, 120);
await page.waitForTimeout(500);
console.log('after 3rd wheel-down (last page):', JSON.stringify(await probe()));

// zoom in until the page is taller than the viewer
for (let i = 0; i < 3; i += 1) {
  await page.getByTestId('zoom-in').click();
  await page.waitForTimeout(400);
}
console.log('zoomed:', JSON.stringify(await probe()));

// mid-page wheel should scroll inside the page
const before = await probe();
await page.mouse.wheel(0, 120);
await page.waitForTimeout(300);
const after = await probe();
console.log('mid-page wheel:', JSON.stringify({ before: { s: before.scrollTop, p: before.page }, after: { s: after.scrollTop, p: after.page } }));

// wheel to the bottom, then one more
let guard = 0;
while (guard < 40) {
  const s = await probe();
  if (s.overflow - s.scrollTop <= 2) break;
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(60);
  guard += 1;
}
console.log('at bottom after', guard, 'wheels:', JSON.stringify(await probe()));
await page.mouse.wheel(0, 120);
await page.waitForTimeout(600);
console.log('after edge wheel-down:', JSON.stringify(await probe()));

await browser.close();
