/**
 * Independent saved-value evidence check for qa/REPORT.md.
 * Drives the served app, saves a filled scripted-calculations copy, then
 * inspects the downloaded bytes and reopens the copy in a fresh context.
 *
 * Run from qa/ with APP_URL pointing at the preview server:
 *   $env:APP_URL='http://127.0.0.1:4387/'; node evidence/saved-value-check.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appearanceEncodesText, inspectWithPdfLib, sha256 } from '../tests/pdf-inspect.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QA_ROOT = path.resolve(__dirname, '..');
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4387/';
const FIXTURE = path.join(QA_ROOT, 'fixtures', 'generated', 'scripted-calculations.pdf');
const OUT_DIR = path.join(__dirname, 'final-independent');
const SAVED_COPY = path.join(OUT_DIR, 'saved-scripted-calculations.pdf');

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function field(page, camelName) {
  const words = camelName.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/\s+/).filter(Boolean);
  const humanized = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const name = new RegExp(`^(?:${escape(camelName)}|${escape(humanized)})$`, 'i');
  return page.getByTestId('annotation-layer').getByRole('textbox', { name });
}

async function enterText(locator, value) {
  await locator.focus();
  await locator.press('Control+A');
  if (value === '') await locator.press('Backspace');
  else await locator.pressSequentially(String(value), { delay: 0 });
}

async function waitValue(locator, expected, timeout = 15000) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeout) {
    last = await locator.inputValue();
    if (last === expected) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Expected ${expected}, last value ${last}`);
}

const sourceBefore = readFileSync(FIXTURE);
const sourceHashBefore = sha256(sourceBefore);
mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge', headless: true });
let savedPath;
try {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('file-input').setInputFiles(FIXTURE);
  await page.getByTestId('pdf-canvas').waitFor({ state: 'visible' });

  await enterText(field(page, 'qty'), '3');
  await field(page, 'qty').press('Tab');
  await waitValue(field(page, 'lineTotal'), '$37.50');

  await enterText(field(page, 'feeA'), '20');
  await field(page, 'feeA').press('Tab');
  await waitValue(field(page, 'totalFees'), '$24.50');

  await enterText(field(page, 'formattedNumber'), '1234.5');
  await field(page, 'formattedNumber').press('Tab');
  await waitValue(field(page, 'formattedNumber'), '$1,234.50');

  await enterText(field(page, 'eventDate'), '01/15/2027');
  await field(page, 'eventDate').press('Tab');
  await waitValue(field(page, 'eventDate'), 'Jan 15, 2027');

  await enterText(field(page, 'promoCode'), 'qa-200');
  await field(page, 'promoCode').press('Tab');
  await waitValue(field(page, 'promoCode'), 'QA-200');

  // Pending final edit followed immediately by Save.
  await enterText(field(page, 'feeB'), '5');
  const downloadPromise = page.waitForEvent('download', { timeout: 30000 });
  await page.getByTestId('save-pdf').click();
  const download = await downloadPromise;
  if (await download.failure()) throw new Error('download failed');
  const suggested = download.suggestedFilename();
  savedPath = path.join(OUT_DIR, 'saved-scripted-calculations.pdf');
  await download.saveAs(savedPath);
  await page.getByTestId('status-message').waitFor({ state: 'visible' });
  const statusText = (await page.getByTestId('status-message').textContent()) || '';
  await context.close();

  const savedBytes = readFileSync(savedPath);
  const savedHash = sha256(savedBytes);
  const sourceHashAfter = sha256(readFileSync(FIXTURE));
  const saved = await inspectWithPdfLib(savedBytes);

  const raw = (name) => String(saved.fields[name].value);
  const ap = (name) => saved.fields[name].widgets[0].normal.text;
  const checks = [
    { field: 'lineTotal', raw: raw('lineTotal'), display: '$37.50', apHasDisplay: appearanceEncodesText(ap('lineTotal'), '$37.50') },
    { field: 'totalFees', raw: raw('totalFees'), display: '$25.00', apHasDisplay: appearanceEncodesText(ap('totalFees'), '$25.00') },
    { field: 'formattedNumber', raw: raw('formattedNumber'), display: '$1,234.50', apHasDisplay: appearanceEncodesText(ap('formattedNumber'), '$1,234.50') },
    { field: 'eventDate', raw: raw('eventDate'), display: 'Jan 15, 2027', apHasDisplay: appearanceEncodesText(ap('eventDate'), 'Jan 15, 2027') },
    { field: 'promoCode', raw: raw('promoCode'), display: 'QA-200', apHasDisplay: appearanceEncodesText(ap('promoCode'), 'QA-200') },
    { field: 'qty', raw: raw('qty'), display: '3', apHasDisplay: appearanceEncodesText(ap('qty'), '3') },
    { field: 'feeA', raw: raw('feeA'), display: '20', apHasDisplay: appearanceEncodesText(ap('feeA'), '20') },
    { field: 'feeB', raw: raw('feeB'), display: '5', apHasDisplay: appearanceEncodesText(ap('feeB'), '5') },
  ];

  // Reopen the saved copy in a brand-new context.
  const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  const freshPage = await fresh.newPage();
  await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await freshPage.getByTestId('file-input').setInputFiles(savedPath);
  await freshPage.getByTestId('pdf-canvas').waitFor({ state: 'visible' });
  await freshPage.getByTestId('annotation-layer').waitFor({ state: 'visible' });

  const reopened = {};
  for (const name of ['qty', 'feeA', 'feeB', 'lineTotal', 'totalFees', 'formattedNumber', 'eventDate', 'promoCode']) {
    reopened[name] = await field(freshPage, name).inputValue();
  }

  // The reopened copy is still editable: changing a fee recalculates totals.
  await enterText(field(freshPage, 'feeA'), '30');
  await field(freshPage, 'feeA').press('Tab');
  await waitValue(field(freshPage, 'totalFees'), '$35.00');
  const reopenedRecalculated = { feeA: await field(freshPage, 'feeA').inputValue(), totalFees: await field(freshPage, 'totalFees').inputValue() };
  await fresh.close();

  console.log('APP_URL:', APP_URL);
  console.log('suggestedFilename:', suggested);
  console.log('savedCopyPath:', path.relative(QA_ROOT, savedPath).split(path.sep).join('/'));
  console.log('savedCopySha256:', savedHash);
  console.log('savedCopyBytes:', savedBytes.length);
  console.log('sourceFixtureSha256Before:', sourceHashBefore);
  console.log('sourceFixtureSha256After:', sourceHashAfter);
  console.log('sourceUnchanged:', sourceHashBefore === sourceHashAfter);
  console.log('statusMessageAfterSave:', statusText.trim());
  console.log('');
  console.log('Saved PDF raw /V vs display /AP checks:');
  for (const c of checks) {
    console.log(`  ${c.field}: raw /V = ${JSON.stringify(c.raw)}; expected display = ${JSON.stringify(c.display)}; AP contains display = ${c.apHasDisplay}; reopened UI = ${JSON.stringify(reopened[c.field])}; display persisted = ${reopened[c.field] === c.display}`);
  }
  console.log('');
  console.log(`Reopened copy live edit check: feeA -> ${JSON.stringify(reopenedRecalculated.feeA)}, totalFees -> ${JSON.stringify(reopenedRecalculated.totalFees)}`);

  const failures = [];
  if (sourceHashBefore !== sourceHashAfter) failures.push('source fixture changed');
  for (const c of checks) {
    if (!c.apHasDisplay) failures.push(`${c.field} AP missing display ${c.display}`);
    if (reopened[c.field] !== c.display) failures.push(`${c.field} reopened UI ${reopened[c.field]} != ${c.display}`);
  }
  if (raw('formattedNumber').includes('$') || raw('formattedNumber').includes(',')) {
    failures.push('formattedNumber raw /V is formatted');
  }
  if (raw('eventDate') !== '01/15/2027') failures.push('eventDate raw /V lost');
  if (reopenedRecalculated.totalFees !== '$35.00') failures.push('reopened copy did not recalculate');
  if (failures.length) {
    console.error('FAILURES:', failures);
    process.exitCode = 1;
  } else {
    console.log('');
    console.log('ALL SAVED-VALUE CHECKS PASSED');
  }
} finally {
  await browser.close();
}
