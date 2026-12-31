import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  test,
  expect,
  APP_URL,
  ui,
  textField,
  commitField,
  openBoundaryPdf,
  boundaryFixturePath,
  scriptedFixturePath,
  openScriptedPdf,
  waitForCanvasRendered,
  expectScriptMessage,
  expectNoScriptMessage,
  zoomPercent,
} from './app-fixtures.js';
import { inspectWithPdfLib, sha256 } from './pdf-inspect.js';

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function expectWarning(page, text) {
  const message = ui.scriptMessage(page);
  await expect(message).toBeVisible();
  await expect(message).toContainText(new RegExp(escapeRe(text)));
  return message;
}

function limitWarning(field, detail) {
  return `The validate script for field "${field}" stopped because of the execution limit: ${detail}. Its result is unverified.`;
}

function unsupportedWarning(field, detail) {
  return `The validate script for field "${field}" stopped because of an unsupported JavaScript feature: ${detail}. Its result is unverified.`;
}

async function trigger(page, fieldName, value = 'run') {
  const control = textField(page, fieldName);
  await control.fill(value);
  await commitField(control);
  return control;
}

/** Worker actions are queued in order; a later SYNC proves earlier actions finished. */
async function sync(page) {
  const control = textField(page, 'syncField');
  await control.fill('x');
  await commitField(control);
  await expect(control).toHaveValue('SYNC');
}

async function reloadApp(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
}

test.describe('Boundary limits (docs/script-limits.md) - allowed and over pairs', () => {
  test('per-action step cap: while 11110 allowed / 11111 over; for 19998 allowed / 19999 over', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-steps-actions.pdf');
    await waitForCanvasRendered(page);

    const whileOk = await trigger(page, 'whileOk');
    await sync(page);
    await expectNoScriptMessage(page);
    await expect(whileOk).toHaveValue('run');
    await expect(whileOk).toBeEditable();

    const whileOver = await trigger(page, 'whileOver');
    await expectWarning(page, limitWarning('whileOver', 'Operation limit of 100000 steps exceeded'));
    await expect(whileOver).toHaveValue('run');
    await expect(whileOver).toBeEditable();
    await expect(whileOver).not.toHaveAttribute('aria-invalid', 'true');
    await expect(ui.scriptMessage(page)).not.toContainText('"whileOk"');

    const forOk = await trigger(page, 'forOk');
    await sync(page);
    await expect(forOk).toHaveValue('run');
    await expect(ui.scriptMessage(page)).not.toContainText('"forOk"');

    const forOver = await trigger(page, 'forOver');
    await expectWarning(page, limitWarning('forOver', 'Operation limit of 100000 steps exceeded'));
    await expect(forOver).toHaveValue('run');
    await expect(forOver).toBeEditable();
    await expect(ui.scriptMessage(page)).not.toContainText('"forOk"');
  });

  test('per-document-script step cap: 11110 allowed / 11111 over and rolled back', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-doc-steps-ok.pdf');
    await waitForCanvasRendered(page);
    const okField = await trigger(page, 'docStepField');
    await expect(okField).toHaveValue('doc-step-ok');
    await expectNoScriptMessage(page);

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-doc-steps-over.pdf');
    await waitForCanvasRendered(page);
    const overField = await trigger(page, 'docStepField');
    await expectWarning(
      page,
      'Document script "document:docStepsOver" was not applied (limit: Operation limit of 100000 steps exceeded.). Functions or values it defines are unavailable.',
    );
    await expectWarning(
      page,
      unsupportedWarning('docStepField', 'Unsupported or undefined identifier "docStepOver"'),
    );
    await expect(overField).toHaveValue('run');
    await expect(overField).toBeEditable();
  });

  test('script length 65536 allowed / 65537 skipped for action and document scripts', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-script-length.pdf');
    await waitForCanvasRendered(page);

    const lenOk = await trigger(page, 'lenOk');
    await expect(lenOk).toHaveValue('len-ok');
    await expectNoScriptMessage(page);

    const lenOver = await trigger(page, 'lenOver');
    await expectWarning(
      page,
      'The validate script for field "lenOver" is 65537 characters, above the 65536-character script limit; it was skipped and its result is unverified.',
    );
    await expect(lenOver).toHaveValue('run');
    await expect(lenOver).toBeEditable();
    await expect(ui.scriptMessage(page)).not.toContainText('"lenOk"');

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-doc-length-ok.pdf');
    await waitForCanvasRendered(page);
    const docOk = await trigger(page, 'docLenField');
    await expect(docOk).toHaveValue('doc-len-ok');
    await expectNoScriptMessage(page);

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-doc-length-over.pdf');
    await waitForCanvasRendered(page);
    const docOver = await trigger(page, 'docLenField');
    await expect(docOver).toHaveValue('plain');
    await expectWarning(
      page,
      'Document script "document:docLenOver" is 65537 characters, above the 65536-character script limit; it was skipped.',
    );
  });

  test('total document script size 262144 allowed / fifth script skipped over limit', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-doc-total-ok.pdf');
    await waitForCanvasRendered(page);
    const totalOk = await trigger(page, 'totalField');
    await expect(totalOk).toHaveValue('1234');
    await expectNoScriptMessage(page);

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-doc-total-over.pdf');
    await waitForCanvasRendered(page);
    const totalOver = await trigger(page, 'totalField');
    await expect(totalOver).toHaveValue('1234');
    await expectWarning(
      page,
      'Document JavaScript total size limit of 262144 characters exceeded; "document:docTotal05" and later document scripts were skipped.',
    );

    const fifth = await trigger(page, 'fifthField');
    await expect(fifth).toHaveValue('run');
    await expect(fifth).toBeEditable();
    await expectWarning(page, unsupportedWarning('fifthField', 'Unsupported or undefined identifier "qaTotal5"'));
  });

  test('document script count 64 allowed / 65th skipped', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-doc-count-ok.pdf');
    await waitForCanvasRendered(page);
    const countOk = await trigger(page, 'countField');
    await expect(countOk).toHaveValue('64');
    await expectNoScriptMessage(page);

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-doc-count-over.pdf');
    await waitForCanvasRendered(page);
    const countOver = await trigger(page, 'countField');
    await expect(countOver).toHaveValue('64');
    await expectWarning(
      page,
      'Document script limit of 64 scripts exceeded; "document:docCount65" and later document scripts were skipped.',
    );
  });

  test('call depth 64: rec(63) allowed / rec(64) over', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-call-depth.pdf');
    await waitForCanvasRendered(page);

    const depthOk = await trigger(page, 'depthOk');
    await expect(depthOk).toHaveValue('63');
    await expectNoScriptMessage(page);

    const depthOver = await trigger(page, 'depthOver');
    await expectWarning(page, limitWarning('depthOver', 'Call depth limit of 64 exceeded'));
    await expect(depthOver).toHaveValue('run');
    await expect(depthOver).toBeEditable();
    await expect(ui.scriptMessage(page)).not.toContainText('"depthOk"');
  });

  test('string length 100000 ok / 100001 limit', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-string-length.pdf');
    await waitForCanvasRendered(page);

    const strOk = await trigger(page, 'strOk');
    await expect(strOk).toHaveValue('100000');
    await expectNoScriptMessage(page);

    const strOver = await trigger(page, 'strOver');
    await expectWarning(page, limitWarning('strOver', 'String length limit of 100000 characters exceeded'));
    await expect(strOver).toHaveValue('run');
    await expect(strOver).toBeEditable();
    await expect(ui.scriptMessage(page)).not.toContainText('"strOk"');
  });

  test('array length 1000 ok / 1001 limit for literal, new Array, push, concat, split and index', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-array-limits.pdf');
    await waitForCanvasRendered(page);

    const pairs = [
      ['literalOk', 'literalOver', 'Array literal exceeds the 1000-element limit'],
      ['newArrayOk', 'newArrayOver', 'Array length limit of 1000 exceeded'],
      ['pushOk', 'pushOver', 'Array length limit of 1000 exceeded'],
      ['concatOk', 'concatOver', 'Array length limit of 1000 exceeded'],
      ['splitOk', 'splitOver', 'Array length limit of 1000 exceeded'],
      ['indexOk', 'indexOver', 'Array index exceeds the 1000-element limit'],
    ];

    for (const [okName, overName, detail] of pairs) {
      const okControl = await trigger(page, okName);
      await expect(okControl, `${okName} should allow length 1000`).toHaveValue('1000');
      await expect(ui.scriptMessage(page)).not.toContainText(`"${okName}"`);

      const overControl = await trigger(page, overName);
      await expectWarning(page, limitWarning(overName, detail));
      await expect(overControl, `${overName} should stay editable and unverified`).toHaveValue('run');
      await expect(overControl).toBeEditable();
      await expect(overControl).not.toHaveAttribute('aria-invalid', 'true');
    }
  });

  test('field alerts 20 ok / 21 limit discards pending alerts and result', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-alerts.pdf');
    await waitForCanvasRendered(page);

    const alertsOk = await trigger(page, 'alertsOk');
    await expect(alertsOk).toHaveValue('alerts-ok');
    const region = ui.scriptMessage(page);
    await expect(region).toBeVisible();
    await expect(region).toContainText('FIELD_OK_01');
    await expect(region).toContainText('FIELD_OK_20');
    await expect(region).not.toContainText('Alert limit');

    const alertsOver = await trigger(page, 'alertsOver');
    await expectWarning(page, limitWarning('alertsOver', 'Alert limit of 20 messages per action exceeded'));
    await expect(alertsOver).toHaveValue('run');
    await expect(alertsOver).toBeEditable();
    await expect(alertsOver).not.toHaveAttribute('aria-invalid', 'true');
    await expect(region).not.toContainText('FIELD_OVER_');
  });

  test('document script alerts 20 ok / 21 limit rolls back definitions and keeps first 20 alerts', async ({
    page,
  }) => {
    await openBoundaryPdf(page, 'boundary-doc-alerts-ok.pdf');
    await waitForCanvasRendered(page);
    // Document-script alerts are shown at open; the next edit clears document-sourced messages.
    const okRegion = ui.scriptMessage(page);
    await expect(okRegion).toBeVisible();
    await expect(okRegion).toContainText('DOC_OK_01');
    await expect(okRegion).toContainText('DOC_OK_20');
    await expect(okRegion).not.toContainText('Alert limit');
    const okField = await trigger(page, 'docAlertField');
    await expect(okField).toHaveValue('doc-alert-ok');
    await expectNoScriptMessage(page);

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-doc-alerts-over.pdf');
    await waitForCanvasRendered(page);
    const overRegion = ui.scriptMessage(page);
    await expect(overRegion).toBeVisible();
    await expectWarning(
      page,
      'Document script "document:docAlertsOver" was not applied (limit: Alert limit of 20 messages per action exceeded.). Functions or values it defines are unavailable.',
    );
    await expect(overRegion).toContainText('DOC_OVER_01');
    await expect(overRegion).toContainText('DOC_OVER_20');
    await expect(overRegion).not.toContainText('DOC_OVER_21');

    const plain = await trigger(page, 'plainField');
    await expect(plain).toHaveValue('after-doc-alert-limit');
    // Document warnings persist for the session; document messages were cleared by the edit.
    await expectWarning(
      page,
      'Document script "document:docAlertsOver" was not applied (limit: Alert limit of 20 messages per action exceeded.). Functions or values it defines are unavailable.',
    );

    const callField = await trigger(page, 'callField');
    await expect(callField).toHaveValue('run');
    await expect(callField).toBeEditable();
    await expectWarning(page, unsupportedWarning('callField', 'Unsupported or undefined identifier "docAlertOver"'));
  });

  test('AST node cap 20000 allowed / 20001 limit', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-ast-nodes.pdf');
    await waitForCanvasRendered(page);

    const astOk = await trigger(page, 'astOk');
    await sync(page);
    await expectNoScriptMessage(page);
    await expect(astOk).toHaveValue('run');

    const astOver = await trigger(page, 'astOver');
    await expectWarning(page, limitWarning('astOver', 'Script syntax tree exceeds the 20000-node limit'));
    await expect(astOver).toHaveValue('run');
    await expect(astOver).toBeEditable();
    await expect(ui.scriptMessage(page)).not.toContainText('"astOk"');
  });

  test('parse depth 100 ok / 101 limit for parentheses and arrays; deep blocks RangeError becomes limit', async ({
    page,
  }) => {
    await openBoundaryPdf(page, 'boundary-parse-depth.pdf');
    await waitForCanvasRendered(page);

    const parenOk = await trigger(page, 'parenOk');
    await expect(parenOk).toHaveValue('1');
    const parenOver = await trigger(page, 'parenOver');
    await expectWarning(page, limitWarning('parenOver', 'Script nesting exceeds the 100-level limit'));
    await expect(parenOver).toHaveValue('run');
    await expect(parenOver).toBeEditable();

    const arrayOk = await trigger(page, 'arrayOk');
    await expect(arrayOk).toHaveValue('1');
    const arrayOver = await trigger(page, 'arrayOver');
    await expectWarning(page, limitWarning('arrayOver', 'Script nesting exceeds the 100-level limit'));
    await expect(arrayOver).toHaveValue('run');

    const deepBlocks = await trigger(page, 'deepBlocks');
    await expectWarning(page, limitWarning('deepBlocks', 'Script nesting is too deep'));
    await expect(deepBlocks).toHaveValue('run');
    await expect(deepBlocks).toBeEditable();
    await expect(ui.scriptMessage(page)).not.toContainText('a script error');
  });

  test('wall-clock timeout 1000 ms for an action terminates worker, reports cleanly, and next action uses a fresh worker', async ({
    page,
  }) => {
    await openBoundaryPdf(page, 'boundary-timeout-action.pdf');
    await waitForCanvasRendered(page);

    const started = Date.now();
    const slow = await trigger(page, 'slowAction', 'trigger');
    await expectWarning(
      page,
      'The validate script for field "slowAction" exceeded the 1000 ms wall-clock limit and the worker was terminated; its result is unverified.',
    );
    const elapsed = Date.now() - started;
    expect(elapsed, 'timeout should be enforced by the ~1000 ms timer, not immediately').toBeGreaterThanOrEqual(800);
    expect(elapsed, 'timeout should return promptly').toBeLessThan(10_000);
    await expect(slow).toHaveValue('trigger');
    await expect(slow).toBeEditable();
    await expect(slow).not.toHaveAttribute('aria-invalid', 'true');

    const after = await trigger(page, 'afterTimeout', 'x');
    await expect(after, 'a fresh worker should run the next action normally').toHaveValue('fresh-worker-ok');
    await expect(ui.scriptMessage(page)).not.toContainText('for field "afterTimeout"');
  });

  test('wall-clock timeout 1000 ms during document initialization reports cleanly and app remains usable', async ({
    page,
  }) => {
    const openStarted = Date.now();
    await openBoundaryPdf(page, 'boundary-timeout-init.pdf');
    const openElapsed = Date.now() - openStarted;
    expect(openElapsed, 'initialization timeout should be enforced by the ~1000 ms timer').toBeGreaterThanOrEqual(800);
    expect(openElapsed).toBeLessThan(10_000);
    await expect(textField(page, 'afterInit')).toBeVisible();
    await expect(textField(page, 'afterInit')).toBeEditable();
    await expect(page.locator('[data-testid="error-message"]')).toBeHidden();

    // Initialization warnings are reported to onChange when the first field action runs.
    const actionStarted = Date.now();
    const afterInit = await trigger(page, 'afterInit', 'x');
    await expectWarning(
      page,
      'Document-level JavaScript exceeded the 1000 ms wall-clock limit during initialization and the worker was terminated; document functions are unavailable and actions that depend on them are unverified.',
    );
    await expectWarning(
      page,
      'Document-level JavaScript exceeded the 1000 ms wall-clock limit during initialization and the worker was terminated; the validate script for field "afterInit" was not run and its result is unverified.',
    );
    const actionElapsed = Date.now() - actionStarted;
    expect(actionElapsed).toBeGreaterThanOrEqual(800);
    expect(actionElapsed).toBeLessThan(10_000);
    await expect(afterInit).toHaveValue('x');
    await expect(afterInit).toBeEditable();
    await expect(afterInit).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[data-testid="error-message"]')).toBeHidden();

    // The app is still responsive and can open a valid document cleanly.
    const zoomBefore = await zoomPercent(page);
    await ui.zoomIn(page).click();
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(zoomBefore);

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-timeout-action.pdf');
    await expect(textField(page, 'slowAction')).toBeVisible();
    await expectNoScriptMessage(page);
  });

  test('stale worker replies are discarded on rapid edits', async ({ page }) => {
    await openBoundaryPdf(page, 'boundary-stale.pdf');
    await waitForCanvasRendered(page);

    await page.evaluate(() => {
      window.__qaSeen = { values: [], alerts: [] };
      const input = document.querySelector('[data-testid="annotation-layer"] input[name="staleField"]');
      window.__qaPoll = window.setInterval(() => {
        const value = input ? input.value : '';
        const last = window.__qaSeen.values[window.__qaSeen.values.length - 1];
        if (value !== last) window.__qaSeen.values.push(value);
        const region = document.querySelector('[data-testid="script-message"]');
        const text = region && !region.hidden ? region.innerText : '';
        if (text.includes('STALE_ALERT') && !window.__qaSeen.alerts.includes('STALE_ALERT')) {
          window.__qaSeen.alerts.push('STALE_ALERT');
        }
      }, 5);
    });

    const field = textField(page, 'staleField');
    await field.fill('slow');
    await field.press('Tab');
    // Let the slow action reach the worker, then change the same field again.
    await page.waitForTimeout(120);
    await field.fill('fresh');
    await field.press('Tab');
    await expect(field).toHaveValue('FRESH:fresh', { timeout: 10_000 });

    const seen = await page.evaluate(() => {
      window.clearInterval(window.__qaPoll);
      return window.__qaSeen;
    });
    expect(seen.values, 'stale STALE_RESULT must never be applied').not.toContain('STALE_RESULT');
    expect(seen.alerts, 'stale alert must never be emitted').toEqual([]);
    await expect(ui.scriptMessage(page)).not.toContainText('STALE_ALERT');
    await expect(field).toHaveValue('FRESH:fresh');
    await expect(field).toBeEditable();
  });

  test('isolation: dedicated module worker with ambient network and DOM globals cleared and non-writable', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.__qaWorkerCalls = [];
      window.Worker = class QaTrackedWorker extends NativeWorker {
        constructor(url, options) {
          window.__qaWorkerCalls.push({ url: String(url), type: options && options.type });
          super(url, options);
        }
      };
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const workerPromise = page.waitForEvent('worker', {
      predicate: (worker) => /pdf-js-worker[^/]*\.js$/.test(worker.url()),
      timeout: 15_000,
    });
    await openBoundaryPdf(page, 'boundary-doc-length-ok.pdf');
    const worker = await workerPromise;

    const calls = await page.evaluate(() => window.__qaWorkerCalls);
    const scriptWorkerCalls = calls.filter((call) => /pdf-js-worker[^/]*\.js$/.test(call.url));
    expect(scriptWorkerCalls.length, 'a dedicated script worker should be created').toBeGreaterThanOrEqual(1);
    expect(scriptWorkerCalls[0].type, 'script worker must be a module worker').toBe('module');
    expect(scriptWorkerCalls[0].url, 'script worker asset URL').toMatch(/pdf-js-worker[^/]*\.js$/);

    const blocked = [
      'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',
      'indexedDB', 'caches', 'WebAssembly', 'Worker', 'SharedWorker',
      'BroadcastChannel', 'localStorage', 'sessionStorage', 'document', 'window',
    ];
    const report = await worker.evaluate((names) => names.map((name) => {
      const descriptor = Object.getOwnPropertyDescriptor(self, name);
      return {
        name,
        type: typeof self[name],
        own: Boolean(descriptor),
        writable: descriptor ? descriptor.writable : null,
        configurable: descriptor ? descriptor.configurable : null,
      };
    }), blocked);
    for (const entry of report) {
      expect(entry.type, `${entry.name} must be cleared to undefined in the worker`).toBe('undefined');
      expect(entry.own, `${entry.name} must be defined as own property on worker global`).toBe(true);
      expect(entry.writable, `${entry.name} must be non-writable`).toBe(false);
      expect(entry.configurable, `${entry.name} must be non-configurable`).toBe(false);
    }
  });

  test('isolation: eval, Function and dynamic RegExp are rejected with non-blocking warnings; save still succeeds', async ({
    page,
  }, testInfo) => {
    const fixture = boundaryFixturePath('boundary-isolation.pdf');
    const sourceBefore = readFileSync(fixture);
    const sourceHashBefore = sha256(sourceBefore);

    await openBoundaryPdf(page, 'boundary-isolation.pdf');
    await waitForCanvasRendered(page);

    const evalField = await trigger(page, 'evalProbe', 'eval-input');
    await expectWarning(
      page,
      unsupportedWarning('evalProbe', 'Unsupported or undefined identifier "eval"'),
    );
    await expect(evalField).toHaveValue('eval-input');
    await expect(evalField).toBeEditable();
    await expect(evalField).not.toHaveAttribute('aria-invalid', 'true');

    const functionField = await trigger(page, 'functionProbe', 'function-input');
    await expectWarning(
      page,
      unsupportedWarning('functionProbe', 'Unsupported or undefined identifier "Function"'),
    );
    await expect(functionField).toHaveValue('function-input');
    await expect(functionField).toBeEditable();
    await expect(functionField).not.toHaveAttribute('aria-invalid', 'true');

    const regexField = await trigger(page, 'regexProbe', 'regex-input');
    await expectWarning(
      page,
      unsupportedWarning('regexProbe', 'The constructor "new RegExp(...)" is not supported'),
    );
    await expect(regexField).toHaveValue('regex-input');
    await expect(regexField).toBeEditable();
    await expect(regexField).not.toHaveAttribute('aria-invalid', 'true');

    await expect(ui.scriptMessage(page)).toBeVisible();
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(ui.savePdf(page)).toBeEnabled();

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await ui.savePdf(page).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const suggested = download.suggestedFilename();
    expect(suggested).toMatch(/\.pdf$/i);
    expect(suggested).not.toBe('boundary-isolation.pdf');
    const savedPath = testInfo.outputPath('boundary-isolation-filled.pdf');
    mkdirSync(path.dirname(savedPath), { recursive: true });
    await download.saveAs(savedPath);
    const savedBytes = readFileSync(savedPath);
    expect(savedBytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    await expect(ui.statusMessage(page)).toContainText(/saved|download|copy/i);
    await expect(ui.errorMessage(page)).toBeHidden();
    // Warnings remain visible and non-blocking.
    await expect(ui.scriptMessage(page)).toBeVisible();

    const saved = await inspectWithPdfLib(savedBytes);
    expect(saved.pageCount).toBe(1);
    expect(saved.fields.evalProbe.type).toBe('text');
    expect(saved.fields.evalProbe.value).toBe('eval-input');
    expect(saved.fields.evalProbe.readOnly).toBe(false);
    expect(saved.fields.functionProbe.value).toBe('function-input');
    expect(saved.fields.functionProbe.readOnly).toBe(false);
    expect(saved.fields.regexProbe.value).toBe('regex-input');
    expect(saved.fields.regexProbe.readOnly).toBe(false);
    expect(sha256(readFileSync(fixture)), 'source fixture must stay unchanged').toBe(sourceHashBefore);
  });

  test('rejected values stay visible/editable with aria-invalid, block save via issues, then save after correction', async ({
    page,
  }, testInfo) => {
    await openScriptedPdf(page, 'validation');
    await waitForCanvasRendered(page);

    const age = textField(page, 'age');
    await age.fill('12');
    await commitField(age);
    await expect(age).toHaveAttribute('aria-invalid', 'true');
    await expect(age).toHaveClass(/pdf-field-invalid/);
    await expect(age).toHaveValue('12');
    await expect(age).toBeEditable();

    const email = textField(page, 'email');
    await email.fill('not-an-email');
    await commitField(email);
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(email).toHaveClass(/pdf-field-invalid/);
    await expect(email).toHaveValue('not-an-email');
    await expect(email).toBeEditable();

    const blocking = ui.errorMessage(page);
    await expect(blocking).toBeVisible();
    await expect(blocking).toContainText(/Age must be between 18 and 120/i);
    await expect(blocking).toContainText(/Email must look like name@example\.com/i);

    const downloads = [];
    page.on('download', (download) => downloads.push(download));
    await ui.savePdf(page).click();
    await page.waitForTimeout(750);
    expect(downloads, 'blocked save must not download anything').toHaveLength(0);
    await expect(blocking).toBeVisible();
    await expect(blocking).toContainText(/Age|Email/i);
    await expect(age).toHaveValue('12');
    await expect(age).toBeEditable();
    await expect(email).toHaveValue('not-an-email');
    await expect(email).toBeEditable();

    await age.fill('42');
    await commitField(age);
    await expect(age).not.toHaveAttribute('aria-invalid', 'true');
    await expect(age).toHaveValue('42');
    await email.fill('ada@qa.test');
    await commitField(email);
    await expect(email).not.toHaveAttribute('aria-invalid', 'true');
    await expect(email).toHaveValue('ada@qa.test');
    await expect(blocking).toBeHidden();
    await expect(ui.scriptMessage(page)).toBeHidden();

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await ui.savePdf(page).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    expect(download.suggestedFilename()).not.toBe('scripted-validation.pdf');
    const savedPath = testInfo.outputPath('corrected-validation.pdf');
    mkdirSync(path.dirname(savedPath), { recursive: true });
    await download.saveAs(savedPath);
    expect(readFileSync(savedPath).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    await expect(blocking).toBeHidden();
  });
});
