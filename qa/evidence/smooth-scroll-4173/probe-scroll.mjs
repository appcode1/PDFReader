/** Diagnostic probe: why mid-page mouse.wheel does not scroll the viewer region. */
import { chromium } from 'playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4173/';
const FIXTURE = path.resolve(__dirname, '..', '..', 'fixtures', 'generated', 'qa-form-fixture.pdf');

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on('console', (m) => console.log('PAGE:', m.text()));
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
        passive: e.cancelable,
        scrollTop: document.getElementById('viewerRegion').scrollTop,
      });
    },
    { capture: true, passive: false },
  );
});

// zoom in so the page is taller than the viewer
for (let i = 0; i < 3; i += 1) {
  await page.getByTestId('zoom-in').click();
  await page.waitForTimeout(350);
}

const chain = await page.evaluate(() => {
  const r = document.getElementById('viewerRegion');
  const rect = r.getBoundingClientRect();
  const el = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  const out = [];
  let node = el;
  while (node && node !== document.body) {
    const cs = getComputedStyle(node);
    out.push({
      tag: node.tagName,
      cls: String(node.className || '').slice(0, 40),
      overflowY: cs.overflowY,
      sh: node.scrollHeight,
      ch: node.clientHeight,
      canScroll: node.scrollHeight > node.clientHeight,
    });
    node = node.parentElement;
  }
  const rc = getComputedStyle(r);
  out.push({ tag: 'VIEWER-REGION', overflowY: rc.overflowY, sh: r.scrollHeight, ch: r.clientHeight });
  return out;
});
console.log('chain:', JSON.stringify(chain, null, 1));

const before = await page.evaluate(() => document.getElementById('viewerRegion').scrollTop);
await page.mouse.move(720, 500);
await page.mouse.wheel(0, 200);
await page.waitForTimeout(400);
const after = await page.evaluate(() => document.getElementById('viewerRegion').scrollTop);
console.log('scrollTop before/after:', before, after);
console.log('wheels:', JSON.stringify(await page.evaluate(() => window.__wheels), null, 1));

await browser.close();
