import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  test,
  expect,
  APP_URL,
  ui,
  textField,
  commitField,
  boundaryFixturePath,
  openBoundaryPdf,
  openPdfWithPageCount,
  expectSinglePageSurface,
  waitForCanvasRendered,
} from './app-fixtures.js';
import { sha256 } from './pdf-inspect.js';
import {
  SAMPLE_FILES,
  XFA_UNSUPPORTED_MESSAGE,
  HYBRID_MESSAGE,
  HYBRID_DIVERGENCE_WARNING,
  samplePath,
  openSamplePdf,
  reloadApp,
  xfaLayer,
  expectSingleXfaPageSurface,
  findXfaControl,
  visibleXfaControls,
  extractRawDatasetsXml,
  extractRawTemplateXml,
  assertRawBothStores,
  expectScriptContains,
  expectXfaUnsupported,
  escapeXml,
  visibleXfaControlDetails,
  diffXmlTrees,
  canonicalizeXml,
  findXmlElementByName,
  inspectXfaWithPdfjs,
  inspectActiveXfaDatasets,
  decodeXmlTextEntities,
  changeValues,
} from './xfa-helpers.js';

const SIGNED_SAVE_REASON =
  'This PDF contains a digital signature, so saving an edited copy is blocked. Open an unsigned PDF to save changes.';
const XFA_UNPERSISTABLE_REASON =
  "Saving is disabled because edits to this XFA form cannot be saved reliably (this form's XFA data bindings are not supported for safe saving). Open the form in Adobe Acrobat Reader, or ask the sender for a saved copy in AcroForm format.";
const XFA_UNPERSISTABLE_REASON_RE =
  /^Saving is disabled because edits to this XFA form cannot be saved reliably \(this form['’]s XFA data bindings are not supported for safe saving\)\. Open the form in Adobe Acrobat Reader, or ask the sender for a saved copy in AcroForm format\.$/;

async function editXfaText(control, value) {
  await control.fill(value);
  await control.blur();
}

async function saveDownload(page, testInfo, nameHint) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  await ui.savePdf(page).click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  const suggested = download.suggestedFilename();
  expect(suggested).toMatch(/\.pdf$/i);
  const savedPath = testInfo.outputPath('xfa-downloads', path.basename(suggested || nameHint));
  mkdirSync(path.dirname(savedPath), { recursive: true });
  await download.saveAs(savedPath);
  const bytes = readFileSync(savedPath);
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  return { suggested, savedPath, bytes };
}

async function expectDirtyIndicator(page) {
  await expect(page.getByText('Unsaved edits', { exact: true })).toBeVisible();
}

function sortedChanges(changes) {
  return changes
    .map((change) => ({
      path: change.path,
      kind: change.kind,
      before: change.before,
      after: change.after,
    }))
    .sort((a, b) => `${a.path}|${a.kind}`.localeCompare(`${b.path}|${b.kind}`));
}

/** Assert an XFA datasets before/after node diff contains ONLY the listed edits. */
function expectOnlyDatasetChanges(diff, expectedChanges, label) {
  const actual = sortedChanges(diff.changes);
  const expected = sortedChanges(expectedChanges);
  expect(
    actual,
    `${label}: XFA datasets changed beyond the intended edits; all changes: ${JSON.stringify(actual)}`,
  ).toEqual(expected);
  expect(diff.beforeElements, `${label}: element count before`).toBe(diff.afterElements);
}

/**
 * Strict corruption comparison with required edits plus at most explicitly
 * listed benign optional normalisations (used only for the GivenName trailing
 * space that the coordinator diff classified benign).
 */
function expectAllowedDatasetChanges(diff, { required, optional = [] }, label) {
  const actual = sortedChanges(diff.changes);
  const allowed = sortedChanges([...required, ...optional]);
  for (const expectedChange of sortedChanges(required)) {
    expect(
      actual,
      `${label}: missing intended edit ${JSON.stringify(expectedChange)}; actual changes: ${JSON.stringify(actual)}`,
    ).toContainEqual(expectedChange);
  }
  const isAllowed = (change) =>
    allowed.some(
      (candidate) =>
        candidate.path === change.path &&
        candidate.kind === change.kind &&
        candidate.before === change.before &&
        candidate.after === change.after,
    );
  const unexpected = actual.filter((change) => !isAllowed(change));
  expect(
    unexpected,
    `${label}: unrelated XFA datasets changes (all changes: ${JSON.stringify(actual)})`,
  ).toEqual([]);
  expect(diff.beforeElements, `${label}: element count before`).toBe(diff.afterElements);
  const optionalChanges = actual.filter(
    (change) => !sortedChanges(required).some((req) => JSON.stringify(req) === JSON.stringify(change)),
  );
  return { optionalChanges };
}

/** Verify active datasets resolve via catalog/xref AND match the highest-offset packet. */
function expectCatalogActiveDatasets(bytes, label) {
  const report = inspectActiveXfaDatasets(bytes);
  expect(report.catalogError, `${label}: catalog/xref resolution error`).toBeNull();
  expect(report.catalogXml, `${label}: catalog-resolved datasets packet`).not.toBeNull();
  expect(
    report.catalogMatchesOffset,
    `${label}: active catalog datasets must equal highest-offset packet; report=${JSON.stringify({
      offsetStreamOffset: report.offsetStreamOffset,
      offsetLength: report.offsetLength,
      catalogLength: report.catalogLength,
    })}`,
  ).toBe(true);
  return report;
}

function splitDatasetsAroundData(xml) {
  const openMatch = /<xfa:data(?:\s|>)/.exec(xml);
  expect(openMatch, 'datasets packet should contain an xfa:data element').not.toBeNull();
  const open = openMatch.index;
  const closeTag = '</xfa:data>';
  const close = xml.indexOf(closeTag, open);
  expect(close, 'datasets packet should contain a closing </xfa:data>').toBeGreaterThan(-1);
  return {
    prefix: xml.slice(0, open),
    data: xml.slice(open, close + closeTag.length),
    suffix: xml.slice(close + closeTag.length),
  };
}

function findElementWithPredicate(node, predicate) {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findElementWithPredicate(child, predicate);
    if (found) return found;
  }
  return null;
}

const UNSIGNED_DATASET_PATHS = Object.freeze({
  langPref:
    '/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]/SponsorDetails[1]/genDetails[1]/q2[1]/LangPref[0]',
  paFamilyName:
    '/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]/SponsorDetails[1]/genDetails[1]/q4[3]/PAFamilyName[0]',
  uci: '/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]/SponsorDetails[1]/q7New[7]/UCI[0]',
  sponsorDobYear:
    '/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]/SponsorDetails[1]/genDetails[1]/PADOB[4]/DOBYear[2]',
  applicantDobYear:
    '/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]/SponsorDetails[1]/q3-4-5[5]/dob[1]/DOBYear[2]',
  givenName:
    '/xfa:datasets[0]/xfa:data[1]/form1[0]/Part1[0]/SponsorDetails[1]/q8New[9]/c[1]/GivenName[1]',
});

function extractRawLovFileXml(xml) {
  const open = xml.indexOf('<LOVFile');
  if (open === -1) return null;
  const openEnd = xml.indexOf('>', open);
  if (openEnd === -1) return null;
  const close = xml.indexOf('</LOVFile>', openEnd);
  if (close === -1) return null;
  return xml.slice(open, close + '</LOVFile>'.length);
}

function datasetsTextAt(xml, path) {
  const tree = canonicalizeXml(xml);
  const parts = path.split('/').filter(Boolean);
  let node = tree;
  for (const part of parts) {
    const match = /^([^[\]]+)\[(\d+)\]$/.exec(part);
    if (!match) return null;
    // Diff paths use the absolute child index within the parent, not the
    // occurrence index among same-named siblings.
    const child = (node.children || [])[Number(match[2])];
    if (!child || child.name !== match[1]) return null;
    node = child;
  }
  return node.text;
}

function expectLovFileIntact(beforeXml, afterXml, label) {
  const lovBefore = findXmlElementByName(canonicalizeXml(beforeXml), 'LOVFile');
  const lovAfter = findXmlElementByName(canonicalizeXml(afterXml), 'LOVFile');
  expect(lovBefore, `${label}: source datasets should contain LOVFile lookup lists`).not.toBeNull();
  expect(lovAfter, `${label}: saved datasets should still contain LOVFile lookup lists`).not.toBeNull();
  const other04Before = findElementWithPredicate(lovBefore, (n) => n.name === 'Other' && n.attrs.lic === '04');
  const other04After = findElementWithPredicate(lovAfter, (n) => n.name === 'Other' && n.attrs.lic === '04');
  expect(other04Before, `${label}: source LOVFile Other lic=04`).not.toBeNull();
  expect(other04After, `${label}: saved LOVFile Other lic=04 must survive`).not.toBeNull();
  expect(
    JSON.stringify(lovAfter),
    `${label}: LOVFile lookup lists must be identical before/after save`,
  ).toBe(JSON.stringify(lovBefore));
  const rawBefore = extractRawLovFileXml(beforeXml);
  const rawAfter = extractRawLovFileXml(afterXml);
  expect(rawBefore, `${label}: raw LOVFile element in source`).not.toBeNull();
  expect(rawAfter, `${label}: raw LOVFile element in saved copy`).not.toBeNull();
  expect(
    rawAfter,
    `${label}: LOVFile bytes must be identical before/after save (including Other lic=04)`,
  ).toBe(rawBefore);
}

async function expectControlsInsidePage(page) {
  const report = await page.locator('.pdf-page').evaluate((pageEl) => {
    const pageRect = pageEl.getBoundingClientRect();
    const layer = pageEl.querySelector('.xfaLayer') || pageEl.querySelector('[data-testid="annotation-layer"]');
    if (!layer) return { error: 'missing xfaLayer' };
    const controls = Array.from(layer.querySelectorAll('input, textarea, select')).filter((el) => {
      const style = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    });
    const outside = [];
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      const tolerance = 16;
      if (
        r.left < pageRect.left - tolerance ||
        r.top < pageRect.top - tolerance ||
        r.right > pageRect.right + tolerance ||
        r.bottom > pageRect.bottom + tolerance
      ) {
        outside.push({ tag: el.tagName, label: el.getAttribute('aria-label'), rect: [r.left, r.top, r.width, r.height] });
      }
    }
    return { controls: controls.length, outside, pageRect: [pageRect.left, pageRect.top, pageRect.width, pageRect.height] };
  });
  expect(report.error).toBeUndefined();
  expect(report.controls).toBeGreaterThan(0);
  expect(report.outside, `controls outside XFA page: ${JSON.stringify(report.outside)}`).toEqual([]);
}

test.describe('XFA support (dynamic, hybrid, unsupported, offline, save restrictions)', () => {
  test('real pure dynamic sample renders 7 XFA pages with controls and single-page surface', async ({ page }) => {
    const source = samplePath(SAMPLE_FILES.unsignedPure);
    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    await expect(page.locator('.xfaLayer')).toBeVisible();
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(20);

    await expectSingleXfaPageSurface(page);
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(ui.savePdf(page)).toBeEnabled();

    const family = await findXfaControl(page, {
      tag: 'textarea',
      name: /Family Name/i,
      value: 'Euler',
    });
    expect(family.accessibleName).toMatch(/Family Name/i);
    await expect(family.locator).toHaveValue('Euler');

    const language = await findXfaControl(page, {
      tag: 'select',
      name: /Language Preference/i,
      value: '01',
    });
    await expect(language.locator).toHaveValue('01');

    // Page 2 has its own controls; page 1 controls are absent from DOM/a11y tree.
    await ui.nextPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('2');
    await expectSingleXfaPageSurface(page);
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(10);
    await expect
      .poll(async () =>
        xfaLayer(page).evaluate((root) =>
          Array.from(root.querySelectorAll('textarea')).filter((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.height > 0 &&
              /Family Name/i.test(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`)
            );
          }).length,
        ),
      )
      .toBe(0);
    await ui.prevPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expectSingleXfaPageSurface(page);
    await expect(
      (await findXfaControl(page, { tag: 'textarea', name: /Family Name/i, value: 'Euler' })).locator,
    ).toHaveValue('Euler');
  });

  test('real pure dynamic edits stay dirty across navigation and zoom with aligned controls', async ({ page }) => {
    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(20);
    await expectSingleXfaPageSurface(page);
    await expect(page.getByText('Unsaved edits', { exact: true })).toBeHidden();

    const family = await findXfaControl(page, { tag: 'textarea', name: /Family Name/i, value: 'Euler' });
    const uci = await findXfaControl(page, {
      tag: 'input',
      name: /UCI|Client Id/i,
      value: '123456789',
    });
    const language = await findXfaControl(page, { tag: 'select', name: /Language Preference/i, value: '01' });

    await editXfaText(family.locator, 'TESTFAMILY');
    await expect(family.locator).toHaveValue('TESTFAMILY');
    await expectDirtyIndicator(page);

    await editXfaText(uci.locator, '987654321');
    await language.locator.selectOption({ value: '02' });
    await language.locator.blur();
    await expect(language.locator).toHaveValue('02');
    await expectDirtyIndicator(page);

    // Navigation away and back in single-page mode keeps values and dirty state.
    await ui.nextPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('2');
    await expectSingleXfaPageSurface(page);
    await ui.prevPage(page).click();
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expectSingleXfaPageSurface(page);
    await expect(family.locator).toHaveValue('TESTFAMILY');
    await expect(uci.locator).toHaveValue('987654321');
    await expect(language.locator).toHaveValue('02');
    await expectDirtyIndicator(page);

    // Zoom in twice / out twice: one page, controls aligned, edits intact.
    const zoomBefore = Number.parseFloat((await ui.zoomLevel(page).textContent()) || '0');
    const widthBefore = (await ui.pdfCanvas(page).boundingBox()).width;
    for (let i = 0; i < 2; i += 1) {
      await ui.zoomIn(page).click();
      await expect.poll(async () => Number.parseFloat((await ui.zoomLevel(page).textContent()) || '0')).toBeGreaterThan(zoomBefore);
      await expectSingleXfaPageSurface(page);
      await expect(family.locator).toHaveValue('TESTFAMILY');
      await expect(uci.locator).toHaveValue('987654321');
      await expect(language.locator).toHaveValue('02');
      await expectControlsInsidePage(page);
    }
    const zoomedWidth = (await ui.pdfCanvas(page).boundingBox()).width;
    expect(zoomedWidth).toBeGreaterThan(widthBefore * 1.05);

    for (let i = 0; i < 2; i += 1) {
      await ui.zoomOut(page).click();
      await expectSingleXfaPageSurface(page);
      await expect(family.locator).toHaveValue('TESTFAMILY');
      await expect(uci.locator).toHaveValue('987654321');
      await expect(language.locator).toHaveValue('02');
      await expectControlsInsidePage(page);
    }
    expect((await ui.pdfCanvas(page).boundingBox()).width).toBeLessThan(zoomedWidth * 0.97);
    await expect(ui.pageInput(page)).toHaveValue('1');
    await expectDirtyIndicator(page);
  });

  test('real pure dynamic save persists four edits (Family, UCI, LangPref, sponsor DOBYear) with reconciliation and reopen', async ({
    page,
    browser,
  }, testInfo) => {
    const source = samplePath(SAMPLE_FILES.unsignedPure);
    const sourceHashBefore = sha256(readFileSync(source));
    const sourceBytes = readFileSync(source);
    expectCatalogActiveDatasets(sourceBytes, 'source xfa_filled_unsigned.pdf');
    const beforeDatasetsXml = extractRawDatasetsXml(sourceBytes);
    const beforeTemplateXml = extractRawTemplateXml(sourceBytes);
    expect(beforeDatasetsXml, 'source sample should contain a datasets packet').not.toBeNull();
    expect(beforeTemplateXml, 'source sample should contain a template packet').not.toBeNull();
    const original = {
      langPref: datasetsTextAt(beforeDatasetsXml, UNSIGNED_DATASET_PATHS.langPref),
      paFamilyName: datasetsTextAt(beforeDatasetsXml, UNSIGNED_DATASET_PATHS.paFamilyName),
      uci: datasetsTextAt(beforeDatasetsXml, UNSIGNED_DATASET_PATHS.uci),
      sponsorDobYear: datasetsTextAt(beforeDatasetsXml, UNSIGNED_DATASET_PATHS.sponsorDobYear),
      applicantDobYear: datasetsTextAt(beforeDatasetsXml, UNSIGNED_DATASET_PATHS.applicantDobYear),
      givenName: datasetsTextAt(beforeDatasetsXml, UNSIGNED_DATASET_PATHS.givenName),
    };
    expect(original, 'source sample original values at active XML paths').toEqual({
      langPref: '01',
      paFamilyName: 'Euler',
      uci: '123456789',
      sponsorDobYear: '1707',
      applicantDobYear: '1777',
      givenName: 'Johanna Elisabeth Rosina ',
    });
    const familyToken = 'TESTFAMILY';
    const uciToken = '987654321';
    const langToken = '02';
    const sponsorDobToken = '1789';

    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(20);
    await expect(ui.savePdf(page)).toBeEnabled();

    const family = await findXfaControl(page, { tag: 'textarea', name: /Family Name/i, value: 'Euler' });
    const uci = await findXfaControl(page, {
      tag: 'input',
      name: /UCI|Client Id/i,
      value: '123456789',
    });
    const language = await findXfaControl(page, { tag: 'select', name: /Language Preference/i, value: '01' });
    const sponsorDob = await findXfaControl(page, {
      tag: 'input',
      name: /Person you are sponsoring Date of Birth Year/i,
      value: '1707',
    });

    // Four-edit reconciliation: perform all four edits together before one save.
    await editXfaText(family.locator, familyToken);
    await editXfaText(uci.locator, uciToken);
    await language.locator.selectOption({ value: '02' });
    await language.locator.blur();
    await editXfaText(sponsorDob.locator, sponsorDobToken);
    await expectDirtyIndicator(page);
    await expect(family.locator).toHaveValue(familyToken);
    await expect(uci.locator).toHaveValue(uciToken);
    await expect(language.locator).toHaveValue('02');
    await expect(sponsorDob.locator).toHaveValue(sponsorDobToken);

    const { suggested, savedPath, bytes: savedBytes } = await saveDownload(page, testInfo, 'xfa-unsigned-filled.pdf');
    expect(suggested).not.toBe(SAMPLE_FILES.unsignedPure);
    await expect(ui.statusMessage(page)).toContainText(/Saved a copy/i);
    await expect(ui.statusMessage(page)).not.toContainText(/Unsaved edits/i);
    expect(sha256(readFileSync(source)), 'source sample must remain byte-identical').toBe(sourceHashBefore);

    // Raw saved bytes: resolve the ACTIVE datasets via catalog/xref and cross-check
    // it against the highest-offset packet (never pdf-lib).
    const savedResolution = expectCatalogActiveDatasets(savedBytes, 'saved xfa_filled_unsigned.pdf');
    testInfo.annotations.push({
      type: 'xfa-active-datasets-resolution',
      description: `catalogMatchesOffset=${savedResolution.catalogMatchesOffset} offset=${savedResolution.offsetStreamOffset} offsetLen=${savedResolution.offsetLength} catalogLen=${savedResolution.catalogLength}`,
    });
    const datasets = extractRawDatasetsXml(savedBytes);
    expect(datasets, 'decoded XFA datasets stream').not.toBeNull();
    expect(datasets).toContain(`<PAFamilyName>${escapeXml(familyToken)}</PAFamilyName>`);
    expect(datasets).toContain(`<UCI>${uciToken}</UCI>`);
    expect(datasets).toContain('<LangPref>02</LangPref>');
    expect(datasets).toContain(`<PADOB><DOBDay>15</DOBDay><DOBMonth>04</DOBMonth><DOBYear>${sponsorDobToken}</DOBYear></PADOB>`);
    expect(datasets).not.toContain('<PAFamilyName>Euler</PAFamilyName>');
    expect(datasets).not.toContain('<UCI>123456789</UCI>');
    expect(datasets).not.toContain('<LangPref>01</LangPref>');
    expect(datasets).not.toContain('<DOBYear>1707</DOBYear>');

    // Template packet must be preserved byte-for-byte.
    const afterTemplateXml = extractRawTemplateXml(savedBytes);
    expect(afterTemplateXml, 'saved copy should still contain the template packet').not.toBeNull();
    expect(afterTemplateXml, 'template packet must be byte-identical before/after save').toBe(beforeTemplateXml);
    expect(sha256(Buffer.from(afterTemplateXml, 'utf8'))).toBe(sha256(Buffer.from(beforeTemplateXml, 'utf8')));

    // Corruption regression: only the intended edited leaves may differ (plus
    // the coordinator-approved benign GivenName trailing-space fallback).
    // Everything before <xfa:data> (LOVFile lookup lists), LOVFile itself and
    // everything after </xfa:data> must be byte-identical; LOVFile including
    // Other lic=04 must be deep-equal.
    const beforeParts = splitDatasetsAroundData(beforeDatasetsXml);
    const afterParts = splitDatasetsAroundData(datasets);
    expect(
      afterParts.prefix,
      `datasets bytes before <xfa:data> must be byte-identical; prefix lengths before=${beforeParts.prefix.length} after=${afterParts.prefix.length}`,
    ).toBe(beforeParts.prefix);
    expect(
      decodeXmlTextEntities(afterParts.prefix),
      'datasets decoded XML before <xfa:data> must also be identical',
    ).toBe(decodeXmlTextEntities(beforeParts.prefix));
    expect(
      afterParts.suffix,
      `datasets bytes after </xfa:data> must be byte-identical; suffix lengths before=${beforeParts.suffix.length} after=${afterParts.suffix.length}`,
    ).toBe(beforeParts.suffix);
    expectLovFileIntact(beforeDatasetsXml, datasets, 'xfa_filled_unsigned.pdf');
    const diff = diffXmlTrees(beforeDatasetsXml, datasets);
    const allowedDiff = expectAllowedDatasetChanges(
      diff,
      {
        required: [
          { path: UNSIGNED_DATASET_PATHS.langPref, kind: 'text', before: '01', after: langToken },
          { path: UNSIGNED_DATASET_PATHS.paFamilyName, kind: 'text', before: 'Euler', after: familyToken },
          { path: UNSIGNED_DATASET_PATHS.uci, kind: 'text', before: '123456789', after: uciToken },
          {
            path: UNSIGNED_DATASET_PATHS.sponsorDobYear,
            kind: 'text',
            before: '1707',
            after: sponsorDobToken,
          },
        ],
        optional: [
          {
            path: UNSIGNED_DATASET_PATHS.givenName,
            kind: 'text',
            before: 'Johanna Elisabeth Rosina ',
            after: 'Johanna Elisabeth Rosina',
          },
        ],
      },
      'xfa_filled_unsigned.pdf save',
    );
    const changedPaths = diff.changes.map((change) => change.path);
    for (const requiredPath of [
      UNSIGNED_DATASET_PATHS.langPref,
      UNSIGNED_DATASET_PATHS.paFamilyName,
      UNSIGNED_DATASET_PATHS.uci,
      UNSIGNED_DATASET_PATHS.sponsorDobYear,
    ]) {
      expect(
        changedPaths,
        `four-edit reconciliation: expected leaf ${requiredPath} in diff; actual diff=${JSON.stringify(diff.changes)}`,
      ).toContain(requiredPath);
    }
    const saved = {
      langPref: datasetsTextAt(datasets, UNSIGNED_DATASET_PATHS.langPref),
      paFamilyName: datasetsTextAt(datasets, UNSIGNED_DATASET_PATHS.paFamilyName),
      uci: datasetsTextAt(datasets, UNSIGNED_DATASET_PATHS.uci),
      sponsorDobYear: datasetsTextAt(datasets, UNSIGNED_DATASET_PATHS.sponsorDobYear),
      applicantDobYear: datasetsTextAt(datasets, UNSIGNED_DATASET_PATHS.applicantDobYear),
      givenName: datasetsTextAt(datasets, UNSIGNED_DATASET_PATHS.givenName),
    };
    expect(saved.langPref, 'four-edit reconciliation: LangPref saved value').toBe(langToken);
    expect(saved.paFamilyName, 'four-edit reconciliation: PAFamilyName saved value').toBe(familyToken);
    expect(saved.uci, 'four-edit reconciliation: UCI saved value').toBe(uciToken);
    expect(
      saved.sponsorDobYear,
      `four-edit reconciliation: sponsor DOBYear (${UNSIGNED_DATASET_PATHS.sponsorDobYear}) saved value must be ${sponsorDobToken}; if this is 1707 the edit did not persist`,
    ).toBe(sponsorDobToken);
    expect(saved.applicantDobYear, 'applicant DOBYear (SponsorDetails/q3-4-5/dob/DOBYear) must remain 1777').toBe(
      '1777',
    );
    const whitespaceExactPreserved =
      allowedDiff.optionalChanges.length === 0 && saved.givenName === original.givenName;
    testInfo.annotations.push({
      type: 'xfa-datasets-diff',
      description: `required4EditsPresent=true changes=${diff.changes.length} whitespaceExactPreserved=${whitespaceExactPreserved} givenNameBefore=${JSON.stringify(original.givenName)} givenNameAfter=${JSON.stringify(saved.givenName)} unchangedElements=${diff.unchangedElements}/${diff.beforeElements}`,
    });
    if (!whitespaceExactPreserved) {
      testInfo.annotations.push({
        type: 'xfa-givenname-whitespace-fallback',
        description:
          'coordinator-approved benign GivenName trailing-space normalization observed; non-blocking',
      });
    }

    // Independent enableXfa reload of the actual downloaded bytes in Node PDF.js.
    const pdfjsInspect = await inspectXfaWithPdfjs(savedBytes);
    expect(pdfjsInspect.pageCount).toBe(7);
    const fontWarnings = pdfjsInspect.warnings.filter((warning) => /font/i.test(warning.text));
    const otherWarnings = pdfjsInspect.warnings.filter((warning) => !/font/i.test(warning.text));
    expect(pdfjsInspect.errors, 'Node enableXfa reload errors').toEqual([]);
    expect(otherWarnings, 'Node enableXfa reload must have zero non-font warnings').toEqual([]);
    const pdfjsValues = {
      paFamilyName: pdfjsInspect.controls.find((c) => c.fieldName === 'PAFamilyName')?.value,
      uci: pdfjsInspect.controls.find((c) => c.fieldName === 'UCI' && c.value === uciToken)?.value,
      langPref: pdfjsInspect.controls.find((c) => c.fieldName === 'LangPref')?.value,
      sponsorDobYear: pdfjsInspect.controls.find(
        (c) =>
          /Person you are sponsoring Date of Birth Year/i.test(c.label) && c.fieldName === 'DOBYear',
      )?.value,
      applicantDobYear: pdfjsInspect.controls.find(
        (c) => /Question 4 Date of Birth Year/i.test(c.label) && c.fieldName === 'DOBYear',
      )?.value,
    };
    expect(pdfjsValues, 'Node enableXfa reload rendered control values').toEqual({
      paFamilyName: familyToken,
      uci: uciToken,
      langPref: langToken,
      sponsorDobYear: sponsorDobToken,
      applicantDobYear: '1777',
    });
    testInfo.annotations.push({
      type: 'xfa-node-enablexfa-reload',
      description: `pages=7 errors=0 nonFontWarnings=0 fontFallbackWarnings=${fontWarnings.length} values=${JSON.stringify(pdfjsValues)}`,
    });

    // Reopen the saved copy in a brand-new browser context.
    let reopenedValues = null;
    const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    const freshPage = await fresh.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await freshPage.getByTestId('file-input').setInputFiles(savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggested));
      await expect(freshPage.getByTestId('page-total')).toHaveText(/of\s+7\b/i);
      await expectSingleXfaPageSurface(freshPage);
      await expect.poll(() => visibleXfaControls(freshPage)).toBeGreaterThan(20);
      await expect(freshPage.getByTestId('save-pdf')).toBeEnabled();
      await expect(freshPage.getByTestId('script-message')).toBeHidden();

      const reopenedFamily = await findXfaControl(freshPage, {
        tag: 'textarea',
        name: /Family Name/i,
        value: familyToken,
      });
      await expect(reopenedFamily.locator).toHaveValue(familyToken);
      await expect(reopenedFamily.locator).toBeEditable();

      const reopenedUci = await findXfaControl(freshPage, {
        tag: 'input',
        name: /UCI|Client Id/i,
        value: uciToken,
      });
      await expect(reopenedUci.locator).toHaveValue(uciToken);

      const reopenedLanguage = await findXfaControl(freshPage, {
        tag: 'select',
        name: /Language Preference/i,
        value: '02',
      });
      await expect(reopenedLanguage.locator).toHaveValue('02');

      const reopenedSponsorDob = await findXfaControl(freshPage, {
        tag: 'input',
        name: /Person you are sponsoring Date of Birth Year/i,
        value: sponsorDobToken,
      });
      await expect(reopenedSponsorDob.locator).toHaveValue(sponsorDobToken);
      const reopenedApplicantDob = await findXfaControl(freshPage, {
        tag: 'input',
        name: /Question 4 Date of Birth Year/i,
        value: '1777',
      });
      await expect(reopenedApplicantDob.locator).toHaveValue('1777');

      reopenedValues = {
        paFamilyName: await reopenedFamily.locator.inputValue(),
        uci: await reopenedUci.locator.inputValue(),
        langPref: await reopenedLanguage.locator.inputValue(),
        sponsorDobYear: await reopenedSponsorDob.locator.inputValue(),
        applicantDobYear: await reopenedApplicantDob.locator.inputValue(),
      };
      expect(reopenedValues, 'reopened browser control values').toEqual({
        paFamilyName: familyToken,
        uci: uciToken,
        langPref: langToken,
        sponsorDobYear: sponsorDobToken,
        applicantDobYear: '1777',
      });

      // Continued editability in the reopened copy.
      await editXfaText(reopenedFamily.locator, 'Euler QA Again');
      await expect(reopenedFamily.locator).toHaveValue('Euler QA Again');
      await expect(freshPage.getByTestId('status-message')).toContainText(/Unsaved edits/i);
    } finally {
      await fresh.close();
    }

    const reconciliation = {
      source: { file: SAMPLE_FILES.unsignedPure, bytes: sourceBytes.length, sha256: sourceHashBefore },
      savedCopy: { file: savedPath, bytes: savedBytes.length, sha256: sha256(savedBytes) },
      activeDatasets: {
        catalogMatchesOffset: savedResolution.catalogMatchesOffset,
        offsetStreamOffset: savedResolution.offsetStreamOffset,
        offsetEncoding: savedResolution.offsetEncoding,
        offsetLength: savedResolution.offsetLength,
        catalogLength: savedResolution.catalogLength,
      },
      templateUnchanged: true,
      lovFileByteEqual: true,
      rawPrefixByteIdentical: afterParts.prefix === beforeParts.prefix,
      rawSuffixByteIdentical: afterParts.suffix === beforeParts.suffix,
      whitespaceExactPreserved,
      diffChanges: diff.changes,
      edits: [
        {
          field: 'PAFamilyName',
          control: 'Family Name',
          xmlPath: UNSIGNED_DATASET_PATHS.paFamilyName,
          original: original.paFamilyName,
          saved: saved.paFamilyName,
          reopenedBrowser: reopenedValues.paFamilyName,
          reopenedPdfjs: pdfjsValues.paFamilyName,
        },
        {
          field: 'UCI',
          control: 'UCI/Client Id',
          xmlPath: UNSIGNED_DATASET_PATHS.uci,
          original: original.uci,
          saved: saved.uci,
          reopenedBrowser: reopenedValues.uci,
          reopenedPdfjs: pdfjsValues.uci,
        },
        {
          field: 'LangPref',
          control: 'Language Preference',
          xmlPath: UNSIGNED_DATASET_PATHS.langPref,
          original: original.langPref,
          saved: saved.langPref,
          reopenedBrowser: reopenedValues.langPref,
          reopenedPdfjs: pdfjsValues.langPref,
        },
        {
          field: 'DOBYear (sponsor)',
          control: 'Person you are sponsoring Date of Birth Year',
          xmlPath: UNSIGNED_DATASET_PATHS.sponsorDobYear,
          original: original.sponsorDobYear,
          saved: saved.sponsorDobYear,
          reopenedBrowser: reopenedValues.sponsorDobYear,
          reopenedPdfjs: pdfjsValues.sponsorDobYear,
        },
        {
          field: 'DOBYear (applicant, must remain unchanged)',
          control: 'Question 4 Date of Birth Year',
          xmlPath: UNSIGNED_DATASET_PATHS.applicantDobYear,
          original: original.applicantDobYear,
          saved: saved.applicantDobYear,
          reopenedBrowser: reopenedValues.applicantDobYear,
          reopenedPdfjs: pdfjsValues.applicantDobYear,
        },
      ],
      givenName: {
        xmlPath: UNSIGNED_DATASET_PATHS.givenName,
        original: original.givenName,
        saved: saved.givenName,
      },
      nodeEnableXfaReload: {
        pageCount: pdfjsInspect.pageCount,
        errors: pdfjsInspect.errors,
        fontWarnings: fontWarnings.map((warning) => warning.text),
        nonFontWarnings: otherWarnings.map((warning) => warning.text),
      },
    };
    const reconciliationPath = testInfo.outputPath('four-edit-reconciliation.json');
    writeFileSync(reconciliationPath, JSON.stringify(reconciliation, null, 2));
    testInfo.annotations.push({
      type: 'xfa-four-edit-reconciliation',
      description: `${reconciliationPath} | sponsorDOBYear: original=${original.sponsorDobYear} saved=${saved.sponsorDobYear} reopenedBrowser=${reopenedValues.sponsorDobYear} reopenedPdfjs=${pdfjsValues.sponsorDobYear} | applicantDOBYear: original=${original.applicantDobYear} saved=${saved.applicantDobYear} reopenedBrowser=${reopenedValues.applicantDobYear} | diffChanges=${diff.changes.length} | whitespaceExactPreserved=${whitespaceExactPreserved}`,
    });

    expect(sha256(readFileSync(source)), 'source sample unchanged after reopen').toBe(sourceHashBefore);
  });

  test('signed pure dynamic original renders but blocks save with a visible reason and zero downloads', async ({ page }) => {
    const source = samplePath(SAMPLE_FILES.signedPure);
    const sourceHashBefore = sha256(readFileSync(source));
    const downloads = [];
    page.on('download', (download) => downloads.push(download));

    await openSamplePdf(page, SAMPLE_FILES.signedPure, 7);
    await expect(ui.pageTotal(page)).toHaveText(/of\s+7\b/i);
    // Page 1 carries 64 controls in the XFA layer (47 visible; the rest are
    // conditionally hidden by the form layout).
    await expect(page.locator('.xfaLayer').locator('input, textarea, select')).toHaveCount(64);
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(20);
    await expectSingleXfaPageSurface(page);
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(ui.savePdf(page)).toBeDisabled();
    const region = ui.scriptMessage(page);
    await expect(region).toBeVisible();
    await expect(region).toContainText(SIGNED_SAVE_REASON);
    await expect(region).toContainText(/digital signature/i);
    await expect(region).toContainText(/blocked|saving is disabled/i);
    const saveButton = ui.savePdf(page);
    await expect(saveButton).toHaveAttribute('title', SIGNED_SAVE_REASON);
    await expect(saveButton).toHaveAttribute('aria-label', `Save copy (disabled: ${SIGNED_SAVE_REASON})`);
    await expect(saveButton).toHaveAttribute('aria-describedby', 'saveDisabledReason');
    const described = (await page.locator('#saveDisabledReason').textContent()) || '';
    expect(described.trim()).toBe(`Saving is disabled: ${SIGNED_SAVE_REASON}`);

    await page.keyboard.press('Control+s');
    await page.waitForTimeout(750);
    expect(downloads, 'signed XFA document must not download').toHaveLength(0);
    await expect(ui.statusMessage(page)).toContainText(/Saving is disabled/i);
    expect(sha256(readFileSync(source))).toBe(sourceHashBefore);
  });

  test('real hybrid sample renders AcroForm view with divergence warning; saving syncs both stores and reopens', async ({
    page,
    browser,
  }, testInfo) => {
    const source = samplePath(SAMPLE_FILES.hybridSample);
    const sourceBytes = readFileSync(source);
    const sourceHashBefore = sha256(sourceBytes);
    expectCatalogActiveDatasets(sourceBytes, 'source hybrid-test.pdf');
    const beforeDatasetsXml = extractRawDatasetsXml(sourceBytes);
    const beforeTemplateXml = extractRawTemplateXml(sourceBytes);
    expect(beforeDatasetsXml, 'hybrid sample should contain a datasets packet').not.toBeNull();
    expect(beforeTemplateXml, 'hybrid sample should contain a template packet').not.toBeNull();

    await openSamplePdf(page, SAMPLE_FILES.hybridSample, 3);
    await expectSinglePageSurface(page);
    await expect(page.locator('.xfaLayer')).toHaveCount(0);
    const region = ui.scriptMessage(page);
    await expect(region).toBeVisible();
    await expect(region).toContainText(HYBRID_MESSAGE);
    await expect(region).toContainText(HYBRID_DIVERGENCE_WARNING);
    await expect(ui.errorMessage(page)).toBeHidden();

    // Active representation is AcroForm: displayed values are the AcroForm values.
    const fullName = textField(page, 'fullName');
    await expect(fullName).toHaveValue('Ada Lovelace');
    await expect(fullName).not.toHaveValue('XFA-ONLY-NAME');
    await expect(ui.savePdf(page)).toBeEnabled();

    await fullName.fill('HYBRID EDIT');
    await commitField(fullName);
    await expect(fullName).toHaveValue('HYBRID EDIT');
    await expect(ui.statusMessage(page)).toContainText(/Unsaved edits/i);
    // Divergence warning remains before saving.
    await expect(region).toContainText(HYBRID_MESSAGE);
    await expect(region).toContainText(HYBRID_DIVERGENCE_WARNING);

    const { suggested, savedPath, bytes: savedBytes } = await saveDownload(page, testInfo, 'hybrid-filled.pdf');
    expect(suggested).not.toBe(SAMPLE_FILES.hybridSample);
    await expect(region).toContainText(HYBRID_DIVERGENCE_WARNING);
    await expect(ui.errorMessage(page)).toBeHidden();
    expect(sha256(readFileSync(source))).toBe(sourceHashBefore);

    // Raw saved bytes, no pdf-lib: active datasets resolve via catalog and match
    // the highest-offset packet; edited value must be in /V AND XFA datasets.
    expectCatalogActiveDatasets(savedBytes, 'saved hybrid-test.pdf');
    const datasets = assertRawBothStores(savedBytes, {
      fieldName: 'fullName',
      acroFormValue: 'HYBRID EDIT',
      datasetsValue: 'HYBRID EDIT',
    });
    expect(datasets).not.toContain('XFA-ONLY-NAME');
    // Appended XFA datasets still contain the untouched XFA-only referenceCode.
    expect(datasets).toContain('XFA-REF');
    // Before/after node comparison: only fullName may change in the XFA datasets.
    const afterTemplateXml = extractRawTemplateXml(savedBytes);
    expect(afterTemplateXml, 'hybrid template packet must be unchanged by save').toBe(beforeTemplateXml);
    expectOnlyDatasetChanges(
      diffXmlTrees(beforeDatasetsXml, datasets),
      [
        {
          path: '/xfa:datasets[0]/form1[0]/fullName[0]',
          kind: 'text',
          before: 'XFA-ONLY-NAME',
          after: 'HYBRID EDIT',
        },
      ],
      'samples/hybrid-test.pdf save',
    );

    // Reopen through the app in a fresh context: AcroForm view shows edited value,
    // still labels hybrid and still warns about divergence.
    const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    const freshPage = await fresh.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await freshPage.getByTestId('file-input').setInputFiles(savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggested));
      await expect(freshPage.getByTestId('page-total')).toHaveText(/of\s+3\b/i);
      await expectSinglePageSurface(freshPage);
      await expect(freshPage.locator('.xfaLayer')).toHaveCount(0);
      const freshRegion = freshPage.getByTestId('script-message');
      await expect(freshRegion).toBeVisible();
      await expect(freshRegion).toContainText(HYBRID_MESSAGE);
      await expect(freshRegion).toContainText(HYBRID_DIVERGENCE_WARNING);
      await expect(textField(freshPage, 'fullName')).toHaveValue('HYBRID EDIT');
      await expect(textField(freshPage, 'fullName')).toBeEditable();
      await expect(freshPage.getByTestId('save-pdf')).toBeEnabled();
      // referenceCode (AcroForm REF-000) differs from XFA-REF, so warning still applies.
      await ui.nextPage(freshPage).click();
      await expect(ui.pageInput(freshPage)).toHaveValue('2');
      await expect(textField(freshPage, 'referenceCode')).toHaveValue('REF-000');
    } finally {
      await fresh.close();
    }
  });

  test('handcrafted hybrid fixture opens as AcroForm view with initial divergence and syncs both stores on save', async ({
    page,
    browser,
  }, testInfo) => {
    const fixture = boundaryFixturePath('xfa-hybrid.pdf');
    const fixtureBytes = readFileSync(fixture);
    const sourceHashBefore = sha256(fixtureBytes);
    expectCatalogActiveDatasets(fixtureBytes, 'source xfa-hybrid.pdf');
    const beforeDatasetsXml = extractRawDatasetsXml(fixtureBytes);
    const beforeTemplateXml = extractRawTemplateXml(fixtureBytes);
    expect(beforeDatasetsXml, 'xfa-hybrid.pdf should contain a datasets packet').not.toBeNull();
    expect(beforeTemplateXml, 'xfa-hybrid.pdf should contain a template packet').not.toBeNull();

    await openPdfWithPageCount(page, boundaryFixturePath('xfa-hybrid.pdf'), 2);
    await expectSinglePageSurface(page);
    await expect(page.locator('.xfaLayer')).toHaveCount(0);
    const region = ui.scriptMessage(page);
    await expect(region).toBeVisible();
    await expect(region).toContainText(HYBRID_MESSAGE);
    await expect(region).toContainText(HYBRID_DIVERGENCE_WARNING);
    await expect(ui.errorMessage(page)).toBeHidden();

    // AcroForm values are displayed (Grace Hopper / United Kingdom), not divergent XFA values.
    await expect(textField(page, 'fullName')).toHaveValue('Grace Hopper');
    await expect(textField(page, 'fullName')).not.toHaveValue('Ada Lovelace');
    const country = ui.annotationLayer(page).getByRole('combobox', { name: /country/i });
    await expect(country).toHaveValue('United Kingdom');
    await expect(country).not.toHaveValue('Canada');
    await expect(ui.savePdf(page)).toBeEnabled();

    const fullName = textField(page, 'fullName');
    await fullName.fill('Hybrid Kit Edit');
    await commitField(fullName);
    await expect(region).toContainText(HYBRID_DIVERGENCE_WARNING);

    const { suggested, savedPath, bytes: savedBytes } = await saveDownload(page, testInfo, 'xfa-hybrid-filled.pdf');
    expect(sha256(readFileSync(fixture))).toBe(sourceHashBefore);
    expectCatalogActiveDatasets(savedBytes, 'saved xfa-hybrid.pdf');
    const datasets = assertRawBothStores(savedBytes, {
      fieldName: 'fullName',
      acroFormValue: 'Hybrid Kit Edit',
      datasetsValue: 'Hybrid Kit Edit',
    });
    // Untouched divergent country remains divergent: AcroForm shows United Kingdom
    // while the XFA datasets still carry Canada.
    expect(datasets).toContain('<country>Canada</country>');
    const afterTemplateXml = extractRawTemplateXml(savedBytes);
    expect(afterTemplateXml, 'handcrafted hybrid template packet must be unchanged by save').toBe(beforeTemplateXml);
    expectOnlyDatasetChanges(
      diffXmlTrees(beforeDatasetsXml, datasets),
      [
        {
          path: '/xfa:datasets[0]/form1[0]/fullName[0]',
          kind: 'text',
          before: 'Ada Lovelace',
          after: 'Hybrid Kit Edit',
        },
      ],
      'generated/xfa-hybrid.pdf save',
    );

    // Reopen the saved copy in a fresh context: AcroForm view, edited value,
    // divergence warning still present, no .xfaLayer.
    const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    const freshPage = await fresh.newPage();
    try {
      await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await freshPage.getByTestId('file-input').setInputFiles(savedPath);
      await expect(freshPage.getByTestId('document-filename')).toHaveText(path.basename(suggested));
      await expect(freshPage.getByTestId('page-total')).toHaveText(/of\s+2\b/i);
      await expectSinglePageSurface(freshPage);
      await expect(freshPage.locator('.xfaLayer')).toHaveCount(0);
      const freshRegion = freshPage.getByTestId('script-message');
      await expect(freshRegion).toBeVisible();
      await expect(freshRegion).toContainText(HYBRID_MESSAGE);
      await expect(freshRegion).toContainText(HYBRID_DIVERGENCE_WARNING);
      await expect(textField(freshPage, 'fullName')).toHaveValue('Hybrid Kit Edit');
      const freshCountry = freshPage
        .getByTestId('annotation-layer')
        .getByRole('combobox', { name: /country/i });
      await expect(freshCountry).toHaveValue('United Kingdom');
      await expect(freshPage.getByTestId('save-pdf')).toBeEnabled();
    } finally {
      await fresh.close();
    }
  });

  test('xfa_issue14315 renders content and exposes a non-saveable reason with zero downloads', async ({ page }) => {
    const downloads = [];
    page.on('download', (download) => downloads.push(download));
    await openSamplePdf(page, SAMPLE_FILES.issue14315, 1);
    await expect(ui.pdfCanvas(page)).toBeVisible();
    await expect(ui.annotationLayer(page)).toBeVisible();
    await expect(ui.errorMessage(page)).toBeHidden();

    // Not a blank success: XfaLayer rendered real visual content.
    const layerContent = await xfaLayer(page).evaluate((root) => ({
      text: (root.textContent || '').trim().length,
      elements: root.querySelectorAll('*').length,
      svg: root.querySelectorAll('svg').length,
    }));
    expect(layerContent.text + layerContent.elements + layerContent.svg).toBeGreaterThan(0);

    await expect(ui.savePdf(page)).toBeDisabled();
    const region = ui.scriptMessage(page);
    await expect(region).toBeVisible();
    await expect(region).toContainText(/save|writ|persist|dataset|xfa/i);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(500);
    expect(downloads).toHaveLength(0);
  });

  test('unrenderable XFA real samples show the exact error, disabled save, no stale content and recover', async ({
    page,
  }) => {
    for (const name of [SAMPLE_FILES.issue22023, SAMPLE_FILES.withoutDrFonts]) {
      await reloadApp(page);
      await ui.fileInput(page).setInputFiles(samplePath(name));
      await expectXfaUnsupported(page);
      await expect(page.locator('.xfaLayer')).toHaveCount(0);
    }

    // Recover with a valid XFA document without restarting.
    await reloadApp(page);
    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(ui.filename(page)).toHaveText(SAMPLE_FILES.unsignedPure);
    await expect(ui.pageTotal(page)).toHaveText(/of\s+7\b/i);
    await expectSingleXfaPageSurface(page);
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(20);
  });

  test('handcrafted synthetic XFA: dynamic variants render 8 labeled controls with either-or save gating; placeholder-only and missing-template reject cleanly', async ({
    page,
    browser,
  }, testInfo) => {
    const expectedLabels = [
      { label: 'Full name', match: /full\s*name/i, tag: 'input' },
      { label: 'Quantity', match: /quantity/i, tag: 'input' },
      { label: 'Start date', match: /start\s*date/i, tag: 'input' },
      { label: 'Subscribe to updates', match: /subscribe\s+to\s+updates/i, tag: 'input', type: 'checkbox' },
      { label: 'Email', match: /email/i, tag: 'input', type: 'radio' },
      { label: 'Phone', match: /phone/i, tag: 'input', type: 'radio' },
      { label: 'Post', match: /\bpost\b/i, tag: 'input', type: 'radio' },
      { label: 'Country', match: /country/i, tag: 'select' },
    ];
    const downloads = [];
    page.on('download', (download) => downloads.push(download));

    // Both synthetic dynamic fixtures OPEN in the browser (2 pages, 8 visible
    // labeled controls, single-page surface). Save gating is either-or: a
    // working round trip when Save is enabled, otherwise a disabled Save with a
    // clear reason, zero downloads, and dirty state/edits preserved.
    for (const fileName of ['xfa-dynamic.pdf', 'xfa-external-refs.pdf']) {
      const fixture = boundaryFixturePath(fileName);
      const fixtureBytes = readFileSync(fixture);
      const fixtureHashBefore = sha256(fixtureBytes);
      const requests = [];
      const requestListener = (request) =>
        requests.push({ url: request.url(), method: request.method() });
      page.on('request', requestListener);

      await reloadApp(page);
      await openPdfWithPageCount(page, fixture, 2);
      await expectSingleXfaPageSurface(page);
      await expect(page.locator('.pdf-page')).toHaveCount(1);
      await expect(ui.errorMessage(page)).toBeHidden();
      await expect(ui.pageTotal(page)).toHaveText(/of\s+2\b/i);
      const controls = await visibleXfaControlDetails(page);
      expect(controls, `${fileName}: visible XFA controls`).toHaveLength(8);
      const used = new Set();
      for (const expected of expectedLabels) {
        const index = controls.findIndex(
          (control, i) =>
            !used.has(i) &&
            control.tag === expected.tag &&
            (!expected.type || control.type === expected.type) &&
            expected.match.test(`${control.ariaLabel} ${control.title}`.trim()),
        );
        expect(
          index,
          `${fileName}: missing visible control labeled ${JSON.stringify(expected.label)}; controls=${JSON.stringify(controls)}`,
        ).toBeGreaterThanOrEqual(0);
        used.add(index);
      }
      expect(used.size, `${fileName}: all 8 labels must map to distinct controls`).toBe(8);
      const layerText = (await xfaLayer(page).innerText()).trim();
      for (const expected of expectedLabels) {
        expect(layerText, `${fileName}: rendered XFA text should include ${expected.label}`).toMatch(
          new RegExp(expected.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
        );
      }

      if (fileName === 'xfa-external-refs.pdf') {
        const appOrigin = new URL(APP_URL).origin;
        const external = requests.filter(
          (r) => /^https?:/i.test(r.url) && new URL(r.url).origin !== appOrigin,
        );
        expect(external, `xfa-external-refs.pdf must make zero outbound requests: ${JSON.stringify(external)}`).toEqual([]);
        expect(requests.some((r) => r.url.includes('example.invalid'))).toBe(false);
      }

      const saveButton = ui.savePdf(page);
      const saveEnabled = await saveButton.isEnabled();
      testInfo.annotations.push({
        type: `xfa-save-gating-${fileName}`,
        description: saveEnabled ? 'Save enabled: verifying full round trip' : 'Save disabled: verifying reason and retained edits',
      });

      if (saveEnabled) {
        // Enabled branch is acceptable ONLY with a proven full round trip.
        const editToken = `Round Trip ${fileName.replace(/\.pdf$/i, '')}`;
        const fullName = await findXfaControl(page, {
          tag: 'input',
          name: /full\s*name/i,
          value: 'Ada Lovelace',
        });
        await editXfaText(fullName.locator, editToken);
        await expect(fullName.locator).toHaveValue(editToken);
        await expectDirtyIndicator(page);

        const beforeXml = extractRawDatasetsXml(fixtureBytes);
        expect(beforeXml, `${fileName}: source datasets packet`).not.toBeNull();
        downloads.length = 0;
        const downloadPromise = page.waitForEvent('download', { timeout: 4000 }).catch(() => null);
        await saveButton.click();
        const download = await downloadPromise;
        if (!download) {
          const errorVisible = await ui.errorMessage(page).isVisible().catch(() => false);
          const errorText = errorVisible ? (await ui.errorMessage(page).innerText()).trim() : '';
          const statusText = (await ui.statusMessage(page).innerText()).trim();
          const scriptAfter = (await ui.scriptMessage(page).isVisible().catch(() => false))
            ? (await ui.scriptMessage(page).innerText()).trim()
            : '';
          const titleAfter = (await saveButton.getAttribute('title')) || '';
          const ariaAfter = (await saveButton.getAttribute('aria-label')) || '';
          const disabledAfter = await saveButton.isDisabled();
          const detail =
            `KNOWN GAP: Save was ENABLED before click but produced zero downloads and no round trip ` +
            `(expected upfront disabled with accessible reason). disabledAfterClick=${disabledAfter} ` +
            `downloads=${downloads.length} error=${JSON.stringify(errorText)} status=${JSON.stringify(statusText)} ` +
            `script=${JSON.stringify(scriptAfter)} title=${JSON.stringify(titleAfter)} aria=${JSON.stringify(ariaAfter)}`;
          testInfo.annotations.push({ type: `xfa-save-click-outcome-${fileName}`, description: detail });
          expect.soft(download, detail).not.toBeNull();
          page.off('request', requestListener);
          continue;
        }
        expect(await download.failure()).toBeNull();
        const suggested = download.suggestedFilename();
        expect(suggested).toMatch(/\.pdf$/i);
        const savedPath = testInfo.outputPath(
          'xfa-downloads',
          path.basename(suggested || `${fileName.replace(/\.pdf$/i, '')}-roundtrip.pdf`),
        );
        mkdirSync(path.dirname(savedPath), { recursive: true });
        await download.saveAs(savedPath);
        const savedBytes = readFileSync(savedPath);
        expect(savedBytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        await expect(ui.statusMessage(page)).toContainText(/Saved a copy/i);
        expect(sha256(readFileSync(fixture)), `${fileName}: source must stay unchanged`).toBe(fixtureHashBefore);
        expectCatalogActiveDatasets(savedBytes, `${fileName} round-trip saved copy`);
        const afterXml = extractRawDatasetsXml(savedBytes);
        expect(afterXml, `${fileName}: saved copy datasets packet`).not.toBeNull();
        expect(afterXml).toContain(editToken);
        expectOnlyDatasetChanges(
          diffXmlTrees(beforeXml, afterXml),
          [
            {
              path: '/xfa:datasets[0]/xfa:data[0]/form1[0]/fullName[0]',
              kind: 'text',
              before: 'Ada Lovelace',
              after: editToken,
            },
          ],
          `${fileName} round-trip save`,
        );

        const fresh = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
        const freshPage = await fresh.newPage();
        try {
          await freshPage.goto(APP_URL, { waitUntil: 'domcontentloaded' });
          await openPdfWithPageCount(freshPage, savedPath, 2);
          await expect(freshPage.locator('.xfaLayer')).toBeVisible();
          await expect(freshPage.getByTestId('error-message')).toBeHidden();
          const reopened = await findXfaControl(freshPage, {
            tag: 'input',
            name: /full\s*name/i,
            value: editToken,
          });
          await expect(reopened.locator).toHaveValue(editToken);
        } finally {
          await fresh.close();
        }
      } else {
        // Disabled branch: UPFRONT disabled Save with the exact accessible
        // reason, zero downloads, edits and dirty state preserved; Ctrl+S is a
        // no-op that re-shows the reason and keeps the unsaved-edits status.
        await expect(saveButton).toBeDisabled();
        await expect(ui.errorMessage(page)).toBeHidden();
        const region = ui.scriptMessage(page);
        await expect(region).toBeVisible();
        await expect(region).toHaveAttribute('role', 'status');
        await expect(region).toHaveAttribute('aria-live', 'polite');
        const collapse = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const scriptText = collapse(await region.innerText());
        expect(scriptText, `${fileName}: live region must contain the exact disabled reason`).toContain(
          XFA_UNPERSISTABLE_REASON,
        );
        expect(
          scriptText.split(XFA_UNPERSISTABLE_REASON).length - 1,
          `${fileName}: disabled reason must appear exactly once in the live region`,
        ).toBe(1);
        expect(scriptText, `${fileName}: no duplicated Saving-is-disabled prefix`).not.toMatch(
          /Saving is disabled:\s*Saving is disabled/i,
        );
        const warningItems = (await page.locator('#warningList .feedback-item-text').allTextContents()).map(collapse);
        expect(
          warningItems.filter((item) => item === XFA_UNPERSISTABLE_REASON).length,
          `${fileName}: exactly one warning item with the reason; items=${JSON.stringify(warningItems)}`,
        ).toBe(1);

        const title = (await saveButton.getAttribute('title')) || '';
        expect(title, `${fileName}: save button title must be the exact disabled reason`).toBe(
          XFA_UNPERSISTABLE_REASON,
        );
        expect(title, `${fileName}: title must match final reason pattern`).toMatch(XFA_UNPERSISTABLE_REASON_RE);
        const aria = (await saveButton.getAttribute('aria-label')) || '';
        expect(aria, `${fileName}: save button aria-label must carry the disabled reason`).toBe(
          `Save copy (disabled: ${XFA_UNPERSISTABLE_REASON})`,
        );
        await expect(saveButton).toHaveAttribute('aria-describedby', 'saveDisabledReason');
        const describedText = collapse(await page.locator('#saveDisabledReason').textContent());
        expect(describedText, `${fileName}: #saveDisabledReason must contain the exact reason once`).toBe(
          XFA_UNPERSISTABLE_REASON,
        );
        expect(
          describedText.split(XFA_UNPERSISTABLE_REASON).length - 1,
          `${fileName}: #saveDisabledReason must not duplicate the reason`,
        ).toBe(1);
        const noRetryAdvice = /\b(retry|try again|reload|refresh|attempt again|save again)\b/i;
        expect(
          `${scriptText} ${title} ${aria} ${describedText}`,
          `${fileName}: permanent save limitation must not show retry advice / retry hint`,
        ).not.toMatch(noRetryAdvice);

        const fullName = await findXfaControl(page, {
          tag: 'input',
          name: /full\s*name/i,
          value: 'Ada Lovelace',
        });
        await editXfaText(fullName.locator, 'Blocked Save Edit');
        await expect(fullName.locator).toHaveValue('Blocked Save Edit');
        await expectDirtyIndicator(page);
        await expect(ui.statusMessage(page)).toContainText(/Unsaved edits/i);
        await expect(ui.statusMessage(page)).toContainText(/Saving is disabled/i);
        await expect(ui.statusMessage(page)).toContainText(/cannot be saved reliably/i);
        await expect(ui.statusMessage(page)).toContainText(/Unsaved edits/i);
        // Status message must present the reason once (with the prefix added
        // only once if the engine reason does not already include it).
        const dirtyStatusText = collapse(await ui.statusMessage(page).innerText());
        expect(dirtyStatusText, `${fileName}: dirty status should not duplicate the disabled prefix`).not.toMatch(
          /Saving is disabled:\s*Saving is disabled/i,
        );

        // Dismiss the notice, then Ctrl+S must keep edits/dirty, avoid any
        // download, keep the unsaved-edits status, and re-show the reason.
        const dismissButton = page.getByRole('button', { name: /dismiss messages/i });
        if (await dismissButton.isVisible().catch(() => false)) {
          await dismissButton.click();
          await expect(region).toBeHidden();
        }
        downloads.length = 0;
        await page.keyboard.press('Control+s');
        await page.waitForTimeout(700);
        expect(downloads, `${fileName}: disabled Save must not download`).toHaveLength(0);
        await expect(region).toBeVisible();
        await expect(region).toContainText(XFA_UNPERSISTABLE_REASON);
        await expect(region).toContainText(XFA_UNPERSISTABLE_REASON);
        const afterShortcutScript = collapse(await region.innerText());
        expect(
          afterShortcutScript.split(XFA_UNPERSISTABLE_REASON).length - 1,
          `${fileName}: Ctrl+S must re-show the reason exactly once`,
        ).toBe(1);
        await expect(fullName.locator).toHaveValue('Blocked Save Edit');
        await expectDirtyIndicator(page);
        await expect(ui.statusMessage(page)).toContainText(/Unsaved edits/i);
        await expect(ui.statusMessage(page)).toContainText(/Saving is disabled/i);
        await expect(saveButton).toBeDisabled();
        await expect(ui.errorMessage(page)).toBeHidden();
        await expect(ui.filename(page)).toHaveText(fileName);
        expect(await page.locator('body').innerText(), `${fileName}: no retry advice or Retry button text`).not.toMatch(
          noRetryAdvice,
        );
        await expect(page.getByRole('button', { name: /retry|try again/i })).toHaveCount(0);
        expect(sha256(readFileSync(fixture)), `${fileName}: source must stay unchanged`).toBe(fixtureHashBefore);
        testInfo.annotations.push({
          type: `xfa-upfront-disabled-${fileName}`,
          description: `Save disabled upfront; reason verified exact once in live region/#saveDisabledReason/title/aria-label/aria-describedby; edit retained/dirty after Ctrl+S; zero downloads; no retry advice/button`,
        });
      }
      page.off('request', requestListener);
    }

    // Placeholder-only and missing-template fixtures never produce a blank success.
    for (const fileName of ['xfa-placeholder-only.pdf', 'xfa-missing-template.pdf']) {
      await reloadApp(page);
      await ui.fileInput(page).setInputFiles(boundaryFixturePath(fileName));
      await expectXfaUnsupported(page);
      await expect(page.locator('.xfaLayer')).toHaveCount(0);
      await expect(ui.statusMessage(page)).toContainText(/No document opened/i);
    }

    await reloadApp(page);
    await openBoundaryPdf(page, 'boundary-steps-actions.pdf');
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect(ui.pdfCanvas(page)).toBeVisible();
  });

  test('offline isolation: opening and editing XFA fixtures makes no external or non-GET requests', async ({ page }) => {
    const requests = [];
    page.on('request', (request) => {
      requests.push({ url: request.url(), method: request.method(), resourceType: request.resourceType() });
    });

    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    await expect.poll(() => visibleXfaControls(page)).toBeGreaterThan(20);
    const family = await findXfaControl(page, { tag: 'textarea', name: /Family Name/i, value: 'Euler' });
    await editXfaText(family.locator, 'Offline QA');
    const language = await findXfaControl(page, { tag: 'select', name: /Language Preference/i, value: '01' });
    await language.locator.selectOption({ value: '02' });
    await language.locator.blur();

    await reloadApp(page);
    await openSamplePdf(page, SAMPLE_FILES.hybridSample, 3);
    await expect(ui.pageTotal(page)).toHaveText(/of\s+3\b/i);
    const fullName = textField(page, 'fullName');
    await fullName.fill('Offline Hybrid');
    await commitField(fullName);

    // Synthetic fixture referencing https://example.invalid image/link resources:
    // it opens as a 2-page XFA with 8 labeled controls and readable text, and
    // opening it must not fetch those external resources.
    await reloadApp(page);
    await openPdfWithPageCount(page, boundaryFixturePath('xfa-external-refs.pdf'), 2);
    await expectSingleXfaPageSurface(page);
    await expect(ui.errorMessage(page)).toBeHidden();
    await expect.poll(() => visibleXfaControls(page)).toBe(8);
    const externalLayerText = (await xfaLayer(page).innerText()).trim();
    expect(externalLayerText.length, 'xfa-external-refs.pdf should render readable text').toBeGreaterThan(10);
    expect(externalLayerText).toMatch(/Full name/i);

    const appOrigin = new URL(APP_URL).origin;
    const external = requests.filter((r) => /^https?:/i.test(r.url) && new URL(r.url).origin !== appOrigin);
    expect(external, `unexpected external requests: ${JSON.stringify(external)}`).toEqual([]);
    const forbiddenScheme = requests.filter((r) => /^(wss?|ftp):/i.test(r.url));
    expect(forbiddenScheme).toEqual([]);
    const nonGet = requests.filter((r) => r.method !== 'GET');
    expect(nonGet, `unexpected non-GET requests: ${JSON.stringify(nonGet)}`).toEqual([]);
    expect(requests.some((r) => r.url.includes('example.invalid'))).toBe(false);
    // No document content or field data leaked into query strings.
    expect(requests.some((r) => /[?&](data|value|field|name)=/i.test(r.url))).toBe(false);
  });

  test('DOBYear ground truth from raw XFA bytes is the sponsor path 1707 in both samples and the app renders 1707', async ({
    page,
  }) => {
    for (const sampleName of [SAMPLE_FILES.unsignedPure, SAMPLE_FILES.signedPure]) {
      const bytes = readFileSync(samplePath(sampleName));
      const datasetsXml = extractRawDatasetsXml(bytes);
      expect(datasetsXml, `${sampleName}: datasets packet`).not.toBeNull();
      const tree = canonicalizeXml(datasetsXml);
      const dobNodes = [];
      const walk = (node, currentPath) => {
        (node.children || []).forEach((child, index) => {
          const childPath = `${currentPath}/${child.name}[${index}]`;
          if (child.name === 'DOBYear') dobNodes.push({ path: childPath, text: child.text });
          walk(child, childPath);
        });
      };
      walk(tree, '');
      // Two controls share the leaf name DOBYear:
      //   SponsorDetails/genDetails/PADOB/DOBYear          -> sponsor's DOB = 1707
      //   SponsorDetails/q3-4-5/dob/DOBYear                -> applicant's own DOB = 1777
      const sponsorDob = dobNodes.find((node) =>
        /\/SponsorDetails\[1\]\/genDetails\[1\]\/PADOB\[4\]\/DOBYear\[2\]$/.test(node.path),
      );
      const ownDob = dobNodes.find((node) =>
        /\/SponsorDetails\[1\]\/q3-4-5\[5\]\/dob\[1\]\/DOBYear\[2\]$/.test(node.path),
      );
      expect(sponsorDob, `${sampleName}: sponsor DOBYear node`).toBeDefined();
      expect(sponsorDob.text, `${sampleName}: SponsorDetails/genDetails/PADOB/DOBYear`).toBe('1707');
      expect(ownDob, `${sampleName}: own DOBYear node`).toBeDefined();
      expect(ownDob.text, `${sampleName}: SponsorDetails/q3-4-5/dob/DOBYear`).toBe('1777');

      // The label "Question 5 Person you are sponsoring Date of Birth Year"
      // belongs to the DOBYear field inside subform PADOB under genDetails.
      const templateXml = extractRawTemplateXml(bytes);
      expect(templateXml, `${sampleName}: template packet`).not.toBeNull();
      const label = 'Question 5 Person you are sponsoring Date of Birth Year in format YYYY';
      const labelIndex = templateXml.indexOf(label);
      expect(labelIndex, `${sampleName}: sponsor DOBYear label in template`).toBeGreaterThan(-1);
      const beforeLabel = templateXml.slice(0, labelIndex);
      expect(beforeLabel.lastIndexOf('<subform name="PADOB"')).toBeGreaterThan(-1);
      expect(beforeLabel.lastIndexOf('<field locale="en_CA" h="12.7mm" name="DOBYear"')).toBeGreaterThan(
        beforeLabel.lastIndexOf('<subform name="PADOB"'),
      );

      const pdfjsInspect = await inspectXfaWithPdfjs(bytes);
      expect(pdfjsInspect.pageCount, `${sampleName}: PDF page count`).toBe(7);
      const sponsorControl = pdfjsInspect.controls.find(
        (control) =>
          /Person you are sponsoring Date of Birth Year/i.test(control.label) &&
          control.fieldName === 'DOBYear',
      );
      expect(sponsorControl, `${sampleName}: PDF.js enableXfa sponsor DOBYear control`).toBeDefined();
      expect(sponsorControl.value, `${sampleName}: sponsor DOBYear rendered by PDF.js`).toBe('1707');
    }

    await openSamplePdf(page, SAMPLE_FILES.unsignedPure, 7);
    const sponsor = await findXfaControl(page, {
      tag: 'input',
      name: /Person you are sponsoring Date of Birth Year/i,
      value: '1707',
    });
    await expect(sponsor.locator).toHaveValue('1707');
    await expect(sponsor.locator).toBeEditable();
  });
});
