import path from 'node:path';
import {
  expect,
  QA_ROOT,
  APP_URL,
  ui,
  openPdfWithPageCount,
  waitForCanvasRendered,
  expectNoScriptMessage,
} from './app-fixtures.js';
import {
  extractXfaPackets,
  extractRawDatasetsXml,
  extractRawTemplateXml,
  parseXmlTree,
  canonicalizeXml,
  canonicalizeXmlTree,
  findXmlElement,
  findXmlElementByName,
  diffXmlTrees,
  changeValues,
  inspectXfaWithPdfjs,
  inspectActiveXfaDatasets,
  decodeXmlTextEntities,
} from './xfa-raw.js';

export const SAMPLES_DIR = path.join(QA_ROOT, 'fixtures', 'samples');

export const SAMPLE_FILES = Object.freeze({
  unsignedPure: 'xfa_filled_unsigned.pdf',
  signedPure: 'xfa_filled_imm1344e.pdf',
  issue14315: 'xfa_issue14315.pdf',
  issue22023: 'xfa_issue22023.pdf',
  withoutDrFonts: 'xfa_without_dr_fonts.pdf',
  hybridSample: 'hybrid-test.pdf',
});

export const XFA_UNSUPPORTED_MESSAGE =
  'This PDF contains an XFA form that could not be rendered. It may be static XFA, missing the /NeedsRendering flag, missing font resources, or use XFA features that PDF.js 4.10.38 does not support.';

export const HYBRID_MESSAGE =
  'Hybrid XFA/AcroForm PDF: showing and saving the AcroForm representation.';

export const HYBRID_DIVERGENCE_WARNING =
  'This PDF contains both XFA and AcroForm data. It is shown as an AcroForm and edits are saved to the AcroForm fields; XFA-only layout, calculations and data may differ or diverge from the saved AcroForm view.';

export function samplePath(name) {
  return path.join(SAMPLES_DIR, name);
}

export async function openSamplePdf(page, name, pageCount) {
  await openPdfWithPageCount(page, samplePath(name), pageCount);
}

export async function reloadApp(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
}

export function xfaLayer(page) {
  return page.locator('.xfaLayer');
}

/**
 * Pure dynamic XFA page surface: single current .pdf-page containing one blank
 * canvas[data-testid=pdf-canvas] and one XfaLayer root [data-testid=annotation-layer].
 */
export async function expectSingleXfaPageSurface(page) {
  await expect(page.locator('.pdf-page')).toHaveCount(1);
  await expect(ui.pdfCanvas(page)).toHaveCount(1);
  await expect(ui.pdfCanvas(page)).toBeVisible();
  await expect(ui.annotationLayer(page)).toHaveCount(1);
  await expect(ui.annotationLayer(page)).toBeVisible();
  await expect(page.locator('.xfaLayer')).toHaveCount(1);
  await expect(page.locator('.xfaLayer.xfaFont')).toHaveCount(1);
  // The annotation-layer testid is either on the XfaLayer root itself or on
  // its immediate engine wrapper containing the single .xfaLayer.xfaFont root.
  const wrapsXfaLayer = await ui.annotationLayer(page).evaluate(
    (el) => el.classList.contains('xfaLayer') || Boolean(el.querySelector('.xfaLayer.xfaFont')),
  );
  expect(wrapsXfaLayer, 'annotation-layer must wrap or be the .xfaLayer root').toBe(true);
}

/**
 * Locate a visible XFA control inside .xfaLayer by accessible name (aria-label
 * or title), optionally disambiguating by current value/checked state. Returns
 * a stable locator plus the matched accessible name for evidence.
 */
export async function findXfaControl(page, { tag = 'input', name, value, checked, fallbackFirst = false }) {
  const layer = xfaLayer(page);
  const info = await layer.evaluate(
    (root, args) => {
      const re = new RegExp(args.source, args.flags);
      const isVisible = (el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      const elements = Array.from(root.querySelectorAll(args.tag));
      const candidates = [];
      elements.forEach((el, index) => {
        const aria = el.getAttribute('aria-label') || '';
        const title = el.getAttribute('title') || '';
        const accessibleName = `${aria} ${title}`.trim();
        if (!re.test(accessibleName)) return;
        if (args.visibleOnly && !isVisible(el)) return;
        candidates.push({
          index,
          accessibleName,
          value: el.value,
          checked: Boolean(el.checked),
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('type') || '',
        });
      });
      let pick = candidates.find(
        (candidate) =>
          (args.value === undefined || String(candidate.value) === String(args.value)) &&
          (args.checked === undefined || candidate.checked === Boolean(args.checked)),
      );
      if (!pick && args.fallbackFirst) pick = candidates[0];
      return { pick, candidates };
    },
    {
      tag,
      source: name.source,
      flags: name.flags,
      value,
      checked,
      visibleOnly: true,
      fallbackFirst,
    },
  );
  if (!info.pick) {
    throw new Error(
      `No visible XFA ${tag} matching ${name}${value !== undefined ? ` with value ${JSON.stringify(value)}` : ''} inside .xfaLayer; candidates: ${JSON.stringify(info.candidates)}`,
    );
  }
  return {
    locator: layer.locator(tag).nth(info.pick.index),
    accessibleName: info.pick.accessibleName,
    info: info.pick,
    candidates: info.candidates,
  };
}

export async function visibleXfaControls(page) {
  return xfaLayer(page).evaluate((root) =>
    Array.from(root.querySelectorAll('input, textarea, select')).filter((el) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0
      );
    }).length,
  );
}

/* ------------------------------------------------------------------ */
/* Raw saved-PDF inspection (never use pdf-lib on saved XFA copies).   */
/* ------------------------------------------------------------------ */

export {
  extractXfaPackets,
  extractRawDatasetsXml,
  extractRawTemplateXml,
  parseXmlTree,
  canonicalizeXml,
  canonicalizeXmlTree,
  findXmlElement,
  findXmlElementByName,
  diffXmlTrees,
  changeValues,
  inspectXfaWithPdfjs,
  inspectActiveXfaDatasets,
  decodeXmlTextEntities,
};

/** Details of every visible XFA control in the current page's .xfaLayer. */
export async function visibleXfaControlDetails(page) {
  return xfaLayer(page).evaluate((root) =>
    Array.from(root.querySelectorAll('input, textarea, select'))
      .filter((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0
        );
      })
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: (el.getAttribute('type') || '').toLowerCase(),
        ariaLabel: el.getAttribute('aria-label') || '',
        title: el.getAttribute('title') || '',
        value: el.value,
        checked: Boolean(el.checked),
      })),
  );
}

function decodePdfHex(hex) {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length % 2 !== 0) return '';
  const bytes = Buffer.from(clean, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString('utf16le');
  }
  return bytes.toString('latin1');
}

function decodePdfLiteral(literal) {
  let out = '';
  for (let i = 0; i < literal.length; i += 1) {
    const ch = literal[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i += 1;
    const esc = literal[i];
    if (esc === undefined) break;
    if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc >= '0' && esc <= '7') {
      let oct = esc;
      for (let k = 0; k < 2 && literal[i + 1] >= '0' && literal[i + 1] <= '7'; k += 1) {
        i += 1;
        oct += literal[i];
      }
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (esc === '\r') {
      if (literal[i + 1] === '\n') i += 1;
    } else if (esc !== '\n') {
      out += esc;
    }
  }
  return out;
}

/** Extract decoded /V strings from raw PDF bytes without loading with pdf-lib. */
export function extractRawPdfNameValues(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const values = [];
  const re = /\/V\s*(?:\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]+>)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const token = match[0].replace(/^\/V\s*/, '');
    if (token.startsWith('<')) values.push(decodePdfHex(token.slice(1, -1)));
    else values.push(decodePdfLiteral(token.slice(1, -1)));
  }
  return values;
}

export function assertRawAcroFormValue(bytes, expected) {
  const values = extractRawPdfNameValues(bytes);
  expect(values, `/V values in raw saved bytes should include ${JSON.stringify(expected)}`).toContain(expected);
  return values;
}

/**
 * Assert raw saved bytes contain an edited value in BOTH representations:
 * raw /V entries (AcroForm) and decoded XFA datasets XML.
 */
export function assertRawBothStores(bytes, { acroFormValue, datasetsValue = acroFormValue, fieldName }) {
  const text = Buffer.from(bytes).toString('latin1');
  if (fieldName) {
    const nameHex = Buffer.from(fieldName, 'latin1').toString('hex');
    const nameUtf16 = Buffer.from(Buffer.from(fieldName, 'utf16le')).swap16().toString('hex');
    const hasFieldName =
      text.includes(`/${fieldName}`) ||
      text.includes(`(${fieldName})`) ||
      text.toLowerCase().includes(nameHex.toLowerCase()) ||
      text.toLowerCase().includes(nameUtf16.toLowerCase());
    expect(hasFieldName, `raw saved bytes should reference field ${fieldName}`).toBe(true);
  }
  assertRawAcroFormValue(bytes, acroFormValue);
  const datasets = extractRawDatasetsXml(bytes);
  expect(datasets, 'saved bytes should contain an xfa:datasets XML packet').not.toBeNull();
  expect(
    datasets.includes(datasetsValue) || datasets.includes(escapeXml(String(datasetsValue))),
    `decoded XFA datasets should contain ${JSON.stringify(datasetsValue)}`,
  ).toBe(true);
  return datasets;
}

export function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function expectScriptContains(page, text) {
  const region = ui.scriptMessage(page);
  await expect(region).toBeVisible();
  await expect(region).toContainText(text);
  return region;
}

export async function expectXfaUnsupported(page) {
  const error = ui.errorMessage(page);
  await expect(error).toBeVisible();
  await expect(error).toContainText(XFA_UNSUPPORTED_MESSAGE);
  await expect(ui.savePdf(page)).toBeDisabled();
  await expect(ui.pdfCanvas(page)).toHaveCount(0);
  await expect(ui.annotationLayer(page)).toHaveCount(0);
  await expect(page.locator('.xfaLayer')).toHaveCount(0);
  await expect(ui.pageTotal(page)).toHaveText(/of\s+0\b/i);
  return error;
}

export { expect, ui, waitForCanvasRendered, expectNoScriptMessage };
