/** Diagnostic probe 2: wheel scrolling vs pointer position. */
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

await page.evaluate(() => {
  window.__wheels = [];
  window.addEventListener(
    'wheel',
    (e) => {
      window.__wheels.push({
        target: `${e.target.tagName}.${String(e.target.className || '').slice(0, 30)}`,
        delta: e.deltaY,
        prevented: e.defaultPrevented,
        y: e.clientY,
        scrollTop: document.getElementById('viewerRegion').scrollTop,
      });
    },
    { capture: true, passive: false },
  );
});

for (let i = 0; i < 3; i += 1) {
  await page.getByTestId('zoom-in').click();
  await page.waitForTimeout(350);
}

const positions = [
  [72, 167],
  [72, 500],
  [400, 500],
  [720, 500],
  [720, 200],
  [1360, 800],
];
for (const [x, y] of positions) {
  const before = await page.evaluate(() => document.getElementById('viewerRegion').scrollTop);
  const hit = await page.evaluate(
    ([px, py]) => {
      const el = document.elementFromPoint(px, py);
      return el ? `${el.tagName}.${String(el.className || '').slice(0, 40)}` : 'null';
    },
    [x, y],
  );
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => document.getElementById('viewerRegion').scrollTop);
  console.log(`(${x},${y}) hit=${hit} scrollTop ${before} -> ${after}`);
}
console.log('wheels:', JSON.stringify(await page.evaluate(() => window.__wheels), null, 1));

await browser.close();
