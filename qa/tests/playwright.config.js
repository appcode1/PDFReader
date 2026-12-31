import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QA_ROOT = path.resolve(__dirname, '..');
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:4173/';

/**
 * On Windows the QA machine has Microsoft Edge and/or Google Chrome installed,
 * so use a real installed browser channel by default instead of requiring
 * `playwright install chromium`. Override with PW_CHANNEL=msedge|chrome|chromium
 * (chromium means Playwright's bundled browser).
 */
function resolveChannel() {
  if (process.env.PW_CHANNEL) {
    return process.env.PW_CHANNEL === 'chromium' ? undefined : process.env.PW_CHANNEL;
  }
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const edge = path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    const chrome = path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (existsSync(edge)) return 'msedge';
    if (existsSync(chrome)) return 'chrome';
  }
  return undefined;
}

export default defineConfig({
  testDir: __dirname,
  testMatch: '*.spec.js',
  outputDir: path.join(QA_ROOT, 'test-results'),
  globalSetup: path.join(__dirname, 'global-setup.js'),
  fullyParallel: true,
  forbidOnly: false,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: APP_URL,
    channel: resolveChannel(),
    headless: process.env.HEADED !== '1',
    acceptDownloads: true,
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 15_000,
    navigationTimeout: 25_000,
    screenshot: 'only-on-failure',
    // Trace screencast frames can race context teardown on Windows; failure
    // screenshots plus Playwright's error context are sufficient evidence.
    trace: 'off',
  },
});
