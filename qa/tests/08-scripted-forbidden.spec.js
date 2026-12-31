import {
  test,
  expect,
  ui,
  openScriptedPdf,
  textField,
  commitField,
  waitForCanvasRendered,
  expectScriptMessage,
} from './app-fixtures.js';

const UNSUPPORTED = /(unsupported|not supported|not allowed|blocked|forbidden|disabled|not available)/i;

test.describe('Scripted PDFs - forbidden APIs', () => {
  test('blocks fetch, document/DOM and eval with clear warnings while fields stay editable and no side effects occur', async ({
    page,
  }) => {
    const externalRequests = [];
    page.on('request', (request) => {
      if (/example\.invalid/i.test(request.url())) externalRequests.push(request.url());
    });

    await openScriptedPdf(page, 'forbidden');
    await waitForCanvasRendered(page);

    await expect(textField(page, 'netProbe')).toHaveValue('safe');
    await expect(textField(page, 'domProbe')).toHaveValue('safe');
    await expect(textField(page, 'evalProbe')).toHaveValue('safe');
    await expect(textField(page, 'evalProbeResult')).toHaveValue('Not executed');

    // Network API: fetch(...) must be blocked with an unsupported-API warning.
    const net = textField(page, 'netProbe');
    await net.fill('net-trigger');
    await commitField(net);
    const netMessage = await expectScriptMessage(page, UNSUPPORTED);
    await expect(netMessage).toContainText(/fetch|network|http|xmlhttprequest/i);
    await expect(net).toBeEditable();
    await expect(net).toHaveValue('net-trigger');
    await net.fill('net-still-editable');
    await expect(net).toBeEditable();
    await expect(net).toHaveValue('net-still-editable');

    // DOM API: document... must be blocked and the DOM must not be modified.
    const dom = textField(page, 'domProbe');
    await dom.fill('dom-trigger');
    await commitField(dom);
    const domMessage = await expectScriptMessage(page, UNSUPPORTED);
    await expect(domMessage).toContainText(/document|DOM/i);
    await expect(dom).toBeEditable();
    await expect(dom).toHaveValue('dom-trigger');
    await dom.fill('dom-still-editable');
    await expect(dom).toBeEditable();
    await expect(dom).toHaveValue('dom-still-editable');
    expect(
      await page.evaluate(() => document.body.hasAttribute('data-qa-forbidden-dom')),
      'blocked DOM script must not mutate the page DOM',
    ).toBe(false);
    expect(await page.evaluate(() => document.body.getAttribute('data-qa-forbidden-dom'))).toBeNull();

    // eval(...) must be blocked and its side effect must never run.
    const evalProbe = textField(page, 'evalProbe');
    await evalProbe.fill('eval-trigger');
    await commitField(evalProbe);
    const evalMessage = await expectScriptMessage(page, UNSUPPORTED);
    await expect(evalMessage).toContainText(/eval/i);
    await expect(evalProbe).toBeEditable();
    await expect(evalProbe).toHaveValue('eval-trigger');
    await evalProbe.fill('eval-still-editable');
    await expect(evalProbe).toBeEditable();
    await expect(evalProbe).toHaveValue('eval-still-editable');
    await expect(textField(page, 'evalProbeResult')).toHaveValue('Not executed');

    // No request to the forbidden URL may have left the browser.
    expect(externalRequests, 'blocked fetch must not issue a network request').toEqual([]);
  });
});
