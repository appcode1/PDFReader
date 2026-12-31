/** Design probe 3: fit overflow on page 1 after settling + first wheel. */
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
await page.waitForFunction(() => /of\s+3\b/.test(document.querySelector('[data-testid="page-total"]').textContent));
await page.waitForTimeout(1500);

const metrics = () =>
  page.evaluate(() => {
    const r = document.getElementById('viewerRegion');
    const canvas = document.querySelector('[data-testid="pdf-canvas"]');
    return {
      overflow: r.scrollHeight - r.clientHeight,
      scrollTop: r.scrollTop,
      sh: r.scrollHeight,
      ch: r.clientHeight,
      canvasH: canvas ? Math.round(canvas.getBoundingClientRect().height) : null,
      zoom: document.querySelector('[data-testid="zoom-level"]').textContent,
      page: document.querySelector('[data-testid="page-input"]').value,
    };
  });

console.log('page1 settled:', JSON.stringify(await metrics()));

// hover a point in the viewer
const point = await page.evaluate(() => {
  const region = document.getElementById('viewerRegion');
  const rect = region.getBoundingClientRect();
  const blocked = 'textarea, select, [role="listbox"], input, button, a[href]';
  for (let fy = 0.1; fy <= 0.9; fy += 0.1) {
    for (let fx = 0.1; fx <= 0.9; fx += 0.1) {
      const x = rect.left + rect.width * fx;
      const y = rect.top + rect.height * fy;
      const el = document.elementFromPoint(x, y);
      if (!el || !region.contains(el) || el.closest(blocked)) continue;
      return { x: Math.round(x), y: Math.round(y), hit: `${el.tagName}.${String(el.className).slice(0, 30)}` };
    }
  }
  return null;
});
console.log('point:', JSON.stringify(point));

await page.mouse.move(point.x, point.y);
await page.mouse.wheel(0, 120);
await page.waitForTimeout(80);
console.log('page1 +80ms after wheel:', JSON.stringify(await metrics()));
await page.waitForTimeout(600);
console.log('page1 +680ms after wheel:', JSON.stringify(await metrics()));

// zoom one step, settle, read overflow
await page.getByTestId('zoom-in').click();
await page.waitForTimeout(700);
console.log('after 1 zoom-in:', JSON.stringify(await metrics()));
await page.getByTestId('zoom-in').click();
await page.waitForTimeout(700);
console.log('after 2 zoom-in:', JSON.stringify(await metrics()));

await browser.close();
