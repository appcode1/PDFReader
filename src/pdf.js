/* PDFReader - PDF engine module (owner: David).
 *
 * Public API:
 *   const session = await openPdf(bytes, container, onChange)
 *   session = {
 *     pageCount, currentPage,
 *     render(scale, pageNumber?), goToPage(pageNumber), save(), destroy()
 *   }
 *
 * Rendering: single current page only. The container holds one
 * .pdf-page[data-page-number="N"] wrapper with one canvas[data-testid="pdf-canvas"]
 * and one annotation layer[data-testid="annotation-layer"]. Other pages are never
 * left in the DOM or accessibility tree.
 *
 * Forms: PDF.js AnnotationLayer native widgets + document-level annotationStorage,
 * save() uses saveDocument() for an editable copy. Accessible widget names come
 * from /TU when present, otherwise a humanized field name, and are re-applied
 * after every render/page change.
 *
 * PDF JavaScript: scripts are extracted as data (src/pdf-actions.js), interpreted
 * only by the allowlisted, capped interpreter in a dedicated worker
 * (src/pdf-js-interpreter.js + src/pdf-js-worker.js), and never executed in the
 * page. Validation/calculation/format/keystroke/blur handlers use the agreed
 * onChange({ dirty, errors, warnings, messages, page, pageCount }) contract.
 */

import {
  AnnotationLayer,
  AnnotationMode,
  GlobalWorkerOptions,
  InvalidPDFException,
  VerbosityLevel,
  XfaLayer,
  createValidAbsoluteUrl,
  getDocument,
  getXfaPageViewport,
} from 'pdfjs-dist';
// Let Vite bundle the PDF.js worker as a regular `.js` module worker. Some
// web servers (e.g. IIS, older nginx/Apache configs) have no MIME mapping for
// `.mjs` and refuse to serve it as JavaScript, which makes PDF.js fail with
// "worker could not be loaded". A `.js` file is served as JavaScript by every
// static host.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import { PDFDocument } from 'pdf-lib';
import html2canvas from 'html2canvas';
import {
  extractPdfActions,
  normalizeMinimalXfaPdf,
  updateXfaDatasetsPdf,
  verifyXfaSavedPdf,
  xfaDataLeafCount,
} from './pdf-actions.js';
import { JS_LIMITS } from './pdf-js-interpreter.js';

GlobalWorkerOptions.workerSrc = workerUrl;

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

const SIGNED_SAVE_REASON =
  'This PDF contains a digital signature, so saving an edited copy is blocked. Open an unsigned PDF to save changes.';
const ENCRYPTED_SAVE_REASON =
  'This PDF is encrypted or permission-protected. You can read and fill it in this session, but saving a copy is disabled because this encrypted PDF cannot be saved reliably by this app.';
const ENCRYPTED_XFA_UNPERSISTABLE_REASON =
  'Saving is disabled because this encrypted XFA form could not prove that edits persist after reopening.';
const CERTIFIED_FILL_WARNING =
  'This PDF has a certification signature that permits form filling. Saving appends an incremental update and keeps the original signed revision intact; signature validity is not assessed by this app.';
const PRINT_RENDER_SCALE = 2; // 144 DPI page rasterisation for static print output
const XFA_RENDER_ERROR =
  'This PDF contains an XFA form that could not be rendered. It may be static XFA, missing the /NeedsRendering flag, missing font resources, or use XFA features that PDF.js 4.10.38 does not support.';
const XFA_NO_DATASETS_REASON =
  'Saving is disabled because this XFA form does not contain a datasets packet that can persist edits safely.';
const XFA_NO_EDITABLE_FIELDS_REASON =
  'Saving is disabled because this XFA form has no interactive fields that can be edited and persisted.';
const XFA_UNPERSISTABLE_REASON =
  "Saving is disabled because edits to this XFA form cannot be saved reliably (this form's XFA data bindings are not supported for safe saving). Open the form in Adobe Acrobat Reader, or ask the sender for a saved copy in AcroForm format.";
const HYBRID_XFA_MESSAGE = 'Hybrid XFA/AcroForm PDF: showing and saving the AcroForm representation.';
const HYBRID_XFA_WARNING =
  'This PDF contains both XFA and AcroForm data. It is shown as an AcroForm and edits are saved to the AcroForm fields; XFA-only layout, calculations and data may differ or diverge from the saved AcroForm view.';
const XFA_PLACEHOLDER_ERROR =
  'This PDF contains only an XFA placeholder message and no interactive form fields, which is not supported here. Open it in Adobe Acrobat Reader, or ask the sender for a standard AcroForm PDF.';

/* Runtime assets are imported through Vite so they are served locally from the
 * app bundle (dev server or dist/assets), never from a CDN. */
const standardFontModules = import.meta.glob('../node_modules/pdfjs-dist/standard_fonts/*', {
  eager: true,
  query: '?url',
  import: 'default',
});
const cmapModules = import.meta.glob('../node_modules/pdfjs-dist/cmaps/*', {
  eager: true,
  query: '?url',
  import: 'default',
});

function mapFileNames(modules) {
  const map = Object.create(null);
  for (const [file, url] of Object.entries(modules)) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    map[name] = url;
  }
  return map;
}

const STANDARD_FONT_URLS = mapFileNames(standardFontModules);
const CMAP_URLS = mapFileNames(cmapModules);

class BundledStandardFontDataFactory {
  async fetch({ filename }) {
    const url = STANDARD_FONT_URLS[filename];
    if (!url) throw new Error(`Standard font data "${filename}" is not bundled.`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Unable to load bundled font data "${filename}".`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

class BundledCMapReaderFactory {
  async fetch({ name }) {
    const url = CMAP_URLS[`${name}.bcmap`];
    if (!url) throw new Error(`CMap "${name}" is not bundled.`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Unable to load bundled CMap "${name}".`);
    return { cMapData: new Uint8Array(await response.arrayBuffer()), isCompressed: true };
  }
}

/* ---------- Encrypted (empty-user-password) XFA helpers ---------- */

function bytesToLatin1(data) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < data.length; i += chunk) {
    out += String.fromCharCode.apply(null, data.subarray(i, Math.min(data.length, i + chunk)));
  }
  return out;
}

/**
 * True when the PDF carries a certification signature (DocMDP) whose transform
 * parameters allow form filling (P = 2 or 3). Such PDFs (for example official
 * IRCC XFA forms) may be filled and incrementally saved by Acrobat Reader
 * without invalidating the original signed revision. This app does not assess
 * signature validity; it only uses this to decide whether form-fill saving is
 * permitted. Signatures without a permissive DocMDP stay save-blocked.
 */
function certificationAllowsFormFill(data) {
  try {
    const text = bytesToLatin1(data);
    if (!text.includes('/DocMDP')) return false;
    const re = /\/TransformMethod\s*\/DocMDP[\s\S]{0,600}?\/TransformParams\s*<<([\s\S]{0,400}?)>>/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      if (/\/P\s+[23]\b/.test(match[1])) return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

function collectXfaTextProbeControls(root) {
  const out = [];
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    const name = typeof node.name === 'string' ? node.name.toLowerCase() : '';
    const attrs = node.attributes || {};
    const isTextInput = name === 'input' && (!attrs.type || String(attrs.type).toLowerCase() === 'text');
    if (name === 'textarea' || isTextInput) {
      const dataId = typeof attrs.dataId === 'string' ? attrs.dataId : '';
      const readOnly = attrs.readOnly === true || attrs.readOnly === 'true' || attrs.readOnly === '1';
      if (dataId && !readOnly && !seen.has(dataId)) {
        seen.add(dataId);
        out.push(dataId);
      }
    }
    for (const child of node.children || []) visit(child);
  };
  visit(root);
  return out;
}

/**
 * Persistence preflight for encrypted pure-XFA forms. PDF.js can preserve the
 * original Standard encryption when it saves a document, but only some XFA
 * templates round-trip cleanly. Apply sentinel edits to up to six text controls
 * in a private probe document, save it, reload the saved bytes and require at
 * least one sentinel to appear in the reopened XFA layout. No visible state is
 * touched and the probe document is always destroyed.
 */
async function probeEncryptedXfaPersistence(pdfBytes) {
  let probe = null;
  let reload = null;
  try {
    probe = await getDocument({
      data: pdfBytes.slice(),
      isEvalSupported: false,
      enableXfa: true,
      useSystemFonts: true,
      useWorkerFetch: false,
      verbosity: VerbosityLevel.ERRORS,
      CMapReaderFactory: BundledCMapReaderFactory,
      StandardFontDataFactory: BundledStandardFontDataFactory,
    }).promise;
    const candidates = [];
    for (let n = 1; n <= probe.numPages && candidates.length < 6; n += 1) {
      const page = await probe.getPage(n);
      const xfa = await page.getXfa();
      for (const id of collectXfaTextProbeControls(xfa)) {
        if (candidates.length >= 6) break;
        if (!candidates.includes(id)) candidates.push(id);
      }
    }
    if (candidates.length === 0) return { ok: false };
    const stamp = Date.now().toString(36).toUpperCase();
    const sentinels = candidates.map((id, index) => ({ id, value: `XFAENCPROBE${index + 1}${stamp}` }));
    for (const entry of sentinels) probe.annotationStorage.setValue(entry.id, { value: entry.value });
    try {
      probe.annotationStorage.setModified = true;
    } catch {
      /* optional */
    }
    const saved = toUint8Array(await probe.saveDocument());
    if (!saved || saved.byteLength === 0) return { ok: false };
    reload = await getDocument({
      data: saved.slice(),
      isEvalSupported: false,
      enableXfa: true,
      useSystemFonts: true,
      useWorkerFetch: false,
      verbosity: VerbosityLevel.ERRORS,
      CMapReaderFactory: BundledCMapReaderFactory,
      StandardFontDataFactory: BundledStandardFontDataFactory,
    }).promise;
    if (!reload.allXfaHtml) return { ok: false };
    const reopened = JSON.stringify(reload.allXfaHtml);
    return { ok: sentinels.some((entry) => reopened.includes(entry.value)) };
  } catch {
    return { ok: false };
  } finally {
    try {
      await reload?.destroy();
    } catch {
      /* ignore */
    }
    try {
      await probe?.destroy();
    } catch {
      /* ignore */
    }
  }
}

/**
 * XFA print rasterisation helper. html2canvas renders native textarea/select
 * controls inconsistently (clipped or blank text) inside an offscreen capture
 * host. Replace every visible text-like control with an absolutely positioned
 * static text overlay using the control's exact box and typography, and keep
 * the original (hidden) control for layout only. Checkboxes and radios remain
 * native and render correctly.
 */
function overlayXfaTextControlsForCapture(layer) {
  const originRect = layer.getBoundingClientRect();
  // Only textareas and selects need replacing: html2canvas renders native
  // text inputs, checkboxes and radios correctly (including hidden ones that
  // the XFA layout positions/overlays itself), but clips textarea text and
  // draws select captions too small.
  const controls = Array.from(layer.querySelectorAll('textarea, select'));
  for (const el of controls) {
    const tag = el.tagName;
    const isSelect = tag === 'SELECT';
    let text = '';
    if (isSelect) {
      const opt = el.selectedOptions && el.selectedOptions[0];
      text = opt ? String(opt.textContent || opt.value || '') : String(el.value || '');
      if (!text.trim()) continue;
    } else {
      text = String(el.value || '');
      if (!text) continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const cs = window.getComputedStyle(el);
    const overlay = document.createElement('div');
    overlay.textContent = isSelect ? text.trim() : text;
    const multiline = tag === 'TEXTAREA' || text.includes('\n');
    const align = cs.textAlign === 'start' ? 'left' : cs.textAlign === 'end' ? 'right' : cs.textAlign || 'left';
    overlay.style.cssText = [
      'position:absolute',
      `left:${rect.left - originRect.left}px`,
      `top:${rect.top - originRect.top}px`,
      `width:${rect.width}px`,
      `height:${rect.height}px`,
      'box-sizing:border-box',
      'overflow:hidden',
      'color:#000000',
      'background:transparent',
      'border:none',
      isSelect
        ? 'font-family:Arial, Helvetica, sans-serif;font-size:10px;font-weight:400;font-style:normal;letter-spacing:normal;'
        : `font-family:${cs.fontFamily || 'Arial, sans-serif'};font-size:${cs.fontSize || '9px'};font-weight:${cs.fontWeight || '400'};font-style:${cs.fontStyle || 'normal'};letter-spacing:${cs.letterSpacing || 'normal'};`,
      `text-align:${isSelect ? 'left' : align}`,
      multiline
        ? 'display:block;line-height:1.2;white-space:pre-wrap;overflow-wrap:anywhere;padding:1px 3px;'
        : 'display:flex;align-items:center;line-height:1.1;white-space:nowrap;padding:0 4px;',
      'z-index:5',
      'pointer-events:none',
    ].join(';');
    layer.append(overlay);
    el.style.visibility = 'hidden';
  }
}

/** Reopens saved encrypted-XFA bytes with PDF.js and checks edited text values survived. */
async function verifyEncryptedXfaSavedPdf(savedBytes, expectedValues, expectedPages) {
  let check = null;
  try {
    check = await getDocument({
      data: savedBytes.slice(),
      isEvalSupported: false,
      enableXfa: true,
      useSystemFonts: true,
      useWorkerFetch: false,
      verbosity: VerbosityLevel.ERRORS,
      CMapReaderFactory: BundledCMapReaderFactory,
      StandardFontDataFactory: BundledStandardFontDataFactory,
    }).promise;
    if (!check.allXfaHtml || check.numPages !== expectedPages) {
      return { ok: false, reason: 'the saved copy did not keep its XFA layout' };
    }
    const reopened = JSON.stringify(check.allXfaHtml);
    for (const value of expectedValues) {
      if (value && !reopened.includes(value)) {
        return { ok: false, reason: 'an edited value was not found after reopening the saved copy' };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'the saved copy could not be reopened' };
  } finally {
    try {
      await check?.destroy();
    } catch {
      /* ignore */
    }
  }
}

/* ---------- Input normalization and error helpers ---------- */

function normalizePdfBytes(bytes) {
  if (bytes === null || bytes === undefined) {
    throw new Error('No PDF data was provided. Choose a PDF file to open.');
  }
  const tag = Object.prototype.toString.call(bytes);
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
  }
  if (bytes instanceof ArrayBuffer || tag === '[object ArrayBuffer]') {
    return new Uint8Array(bytes.slice(0));
  }
  if (tag === '[object SharedArrayBuffer]') {
    return new Uint8Array(bytes).slice();
  }
  throw new Error('Unsupported PDF data. Provide the file contents as a Uint8Array or ArrayBuffer.');
}

function hasPdfHeader(data) {
  const limit = Math.min(data.length - 5, 1024);
  for (let i = 0; i <= limit; i += 1) {
    if (
      data[i] === 0x25 &&
      data[i + 1] === 0x50 &&
      data[i + 2] === 0x44 &&
      data[i + 3] === 0x46 &&
      data[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

function errorMessage(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  return typeof error.message === 'string' ? error.message : String(error);
}

function toOpenError(error) {
  const name = error && error.name ? String(error.name) : '';
  const message = errorMessage(error);
  if (name === 'PasswordException' || /password/i.test(message)) {
    return new Error(
      'This PDF is password-protected and requires a password to open. Password entry is not supported; choose a copy without an open password.',
    );
  }
  if (
    name === 'InvalidPDFException' ||
    error instanceof InvalidPDFException ||
    /invalid pdf|invalid pdf structure|format error|no pdf header/i.test(message)
  ) {
    return new Error('This PDF is damaged, incomplete or not a valid PDF file and cannot be read. Try another copy of the file.');
  }
  if (/worker|setting up fake worker|dynamically imported module/i.test(message)) {
    return new Error('The PDF engine could not start because its worker could not be loaded. Reload the app and try again.');
  }
  if (name === 'MissingPDFException' || name === 'UnexpectedResponseException') {
    return new Error('The PDF file could not be read from the selected data. It may be incomplete or damaged.');
  }
  if (/out of memory|allocation failed|too large/i.test(message)) {
    return new Error('This PDF is too large or complex to load in the browser.');
  }
  return new Error(
    `This PDF could not be opened${message ? `: ${message}` : '.'} It may be damaged or in an unsupported format.`,
  );
}

function toUint8Array(result) {
  if (result instanceof Uint8Array) return result;
  if (ArrayBuffer.isView(result)) {
    return new Uint8Array(result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength));
  }
  const tag = Object.prototype.toString.call(result);
  if (result instanceof ArrayBuffer || tag === '[object ArrayBuffer]') {
    return new Uint8Array(result);
  }
  if (tag === '[object SharedArrayBuffer]') {
    return new Uint8Array(result).slice();
  }
  return null;
}

/* ---------- Pure dynamic XFA persistence preflight ---------- */

function xfaProbeFieldForMeta(meta, originalXml) {
  if (!meta || !meta.dataId) return null;
  if (meta.fieldName && xfaDataLeafCount(originalXml, meta.fieldName) > 0) return meta.fieldName;
  const base = String(meta.dataId).replace(/\d+$/, '');
  if (base && xfaDataLeafCount(originalXml, base) > 0) return base;
  return null;
}

function buildXfaProbeCandidates(controlsByPage, originalXml, datasetValues) {
  const all = [];
  for (const [pageNumber, list] of controlsByPage.entries()) {
    if (!Array.isArray(list)) continue;
    for (const meta of list) all.push({ meta, pageNumber });
  }
  const occurrenceByField = new Map();
  const candidates = [];
  for (const item of all) {
    const { meta } = item;
    if (!meta || !meta.dataId) continue;
    const field = xfaProbeFieldForMeta(meta, originalXml);
    if (!field) continue;
    const isTextarea = meta.tag === 'textarea';
    const isSelect = meta.tag === 'select';
    const isTextInput = meta.tag === 'input' && (meta.type === '' || meta.type === 'text');
    const isCheckbox = meta.tag === 'input' && meta.type === 'checkbox';
    if (!isTextarea && !isSelect && !isTextInput && !isCheckbox) continue;
    const leafCount = xfaDataLeafCount(originalXml, field);
    if (leafCount < 1) continue;
    if (isCheckbox) {
      // Checkbox sentinel/edit must mirror buildXfaSavePlan's boolean mapping.
      if (leafCount !== 1) continue;
      const plainField = field.includes(':') ? field.slice(field.lastIndexOf(':') + 1) : field;
      const datasetKey = Object.prototype.hasOwnProperty.call(datasetValues, field)
        ? field
        : Object.prototype.hasOwnProperty.call(datasetValues, plainField)
          ? plainField
          : null;
      if (!datasetKey) continue;
      const original = String(datasetValues[datasetKey] ?? '').trim();
      let on = meta.xfaOn || 'on';
      let off = meta.xfaOff || 'off';
      if (original === '1' || original === '0') {
        on = '1';
        off = '0';
      } else if (/^(true|false)$/i.test(original)) {
        on = 'true';
        off = 'false';
      }
      const originallyChecked = !/^(|0|false|off|no)$/i.test(original);
      const checked = !originallyChecked;
      const expectedValue = checked ? on : off;
      if (expectedValue === original) continue;
      candidates.push({
        ...item,
        field,
        occurrence: 0,
        expectedValue,
        storageValue: checked ? meta.xfaOn || 'on' : meta.xfaOff || 'off',
        priority: 3,
      });
      continue;
    }
    const occurrence = occurrenceByField.get(field) || 0;
    occurrenceByField.set(field, occurrence + 1);
    if (occurrence >= leafCount) continue;
    candidates.push({
      ...item,
      field,
      occurrence,
      kind: 'text',
      priority: isTextarea ? 0 : isSelect ? 1 : 2,
    });
  }
  const uniqueLeaf = (candidate) => (xfaDataLeafCount(originalXml, candidate.field) === 1 ? 0 : 1);
  candidates.sort((a, b) => a.priority - b.priority || uniqueLeaf(a) - uniqueLeaf(b));
  return candidates.slice(0, 24);
}

/**
 * Persistence preflight for pure dynamic XFA. Runs against a fresh isolated
 * PDF.js document copy and its own annotationStorage; never touches the visible
 * document, DOM, dirty state or source bytes. A form is saveable only when:
 *  1. PDF.js's own XFA serializer preserves the datasets structure and writes
 *     the sentinel value for at least one editable control, and
 *  2. the scoped writer used by save() reproduces the sentinel while leaving
 *     every untouched datasets leaf (including whitespace) identical.
 */
async function probeDynamicXfaPersistence({ pdfBytes, controlsByPage, originalXml, datasetValues }) {
  if (!originalXml) return { ok: false, reason: 'the datasets packet is missing' };
  const candidates = buildXfaProbeCandidates(controlsByPage, originalXml, datasetValues || Object.create(null));
  if (candidates.length === 0) return { ok: false, reason: 'no editable XFA control maps to a datasets leaf' };
  let textSentinel = '__pdfreader_xfa_probe__';
  while (originalXml.includes(textSentinel)) textSentinel += '_';
  let loadingTask = null;
  let probeDoc = null;
  try {
    loadingTask = getDocument({
      data: pdfBytes.slice(),
      isEvalSupported: false,
      enableXfa: true,
      useSystemFonts: true,
      useWorkerFetch: false,
      verbosity: VerbosityLevel.ERRORS,
      CMapReaderFactory: BundledCMapReaderFactory,
      StandardFontDataFactory: BundledStandardFontDataFactory,
    });
    probeDoc = await loadingTask.promise;
    const loadedPages = new Set();
    for (const candidate of candidates) {
      const { meta, pageNumber, field, occurrence, expectedValue, storageValue } = candidate;
      const expected = expectedValue === undefined ? textSentinel : expectedValue;
      const stored = storageValue === undefined ? textSentinel : storageValue;
      try {
        if (!loadedPages.has(pageNumber)) {
          const page = await probeDoc.getPage(pageNumber);
          await page.getXfa();
          loadedPages.add(pageNumber);
        }
        try {
          probeDoc.annotationStorage.remove(meta.dataId);
        } catch {
          /* no previous entry */
        }
        probeDoc.annotationStorage.setValue(meta.dataId, { value: stored });
        let pdfjsBytes = null;
        try {
          pdfjsBytes = toUint8Array(await probeDoc.saveDocument());
        } catch {
          pdfjsBytes = null;
        } finally {
          try {
            probeDoc.annotationStorage.remove(meta.dataId);
          } catch {
            /* ignore probe cleanup failure */
          }
        }
        if (!pdfjsBytes || pdfjsBytes.byteLength === 0) continue;
        const pdfjsCheck = await verifyXfaSavedPdf(
          pdfjsBytes,
          originalXml,
          { [field]: expected },
          { strictUnrelatedLeaves: false },
        );
        if (!pdfjsCheck.ok) continue;
        let scopedBytes = null;
        try {
          scopedBytes = await updateXfaDatasetsPdf(pdfBytes, { [field]: { value: expected, occurrence } });
        } catch {
          scopedBytes = null;
        }
        if (!scopedBytes || scopedBytes.byteLength === 0) continue;
        const scopedCheck = await verifyXfaSavedPdf(scopedBytes, originalXml, { [field]: expected });
        if (!scopedCheck.ok) continue;
        return { ok: true };
      } catch {
        /* try the next editable control */
      }
    }
    return { ok: false, reason: 'no editable XFA control could be persisted reliably' };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) || 'persistence probe failed' };
  } finally {
    try {
      await probeDoc?.destroy();
    } catch {
      /* ignore probe cleanup failure */
    }
    try {
      await loadingTask?.destroy();
    } catch {
      /* ignore probe cleanup failure */
    }
  }
}

function humanizeFieldName(name) {
  let text = String(name || '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function deriveFieldLabel(rawLabel, name) {
  const tu = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (tu) return tu;
  return humanizeFieldName(name) || 'Form field';
}

/**
 * Sanitizes external resource URLs (image src/href, stylesheet links, inline
 * url(...) styles) out of a PDF.js XFA HTML tree before it becomes DOM, so
 * opening an XFA PDF never triggers a network request. Anchor hrefs are left
 * to the safe linkService (validated scheme, opened only on user click).
 * Also returns summary counts for placeholder/empty-content detection.
 */
function prepareXfaHtmlTree(rootNode) {
  const stats = { controls: 0, graphics: 0, text: '', controlsMeta: [] };
  const visit = (node, inheritedFieldName) => {
    if (!node || typeof node !== 'object') return;
    const name = typeof node.name === 'string' ? node.name.toLowerCase() : '';
    const attrs = node.attributes;
    let fieldName = inheritedFieldName;
    if (attrs && typeof attrs === 'object') {
      const ownName = typeof attrs.xfaName === 'string' ? attrs.xfaName.trim() : '';
      if (ownName) fieldName = ownName;
    }
    if (name === 'input' || name === 'textarea' || name === 'select') {
      stats.controls += 1;
      stats.controlsMeta.push({
        tag: name,
        dataId: attrs && typeof attrs.dataId === 'string' ? attrs.dataId : null,
        type: attrs && typeof attrs.type === 'string' ? attrs.type.toLowerCase() : '',
        xfaOn: attrs && typeof attrs.xfaOn === 'string' ? attrs.xfaOn : 'on',
        xfaOff: attrs && typeof attrs.xfaOff === 'string' ? attrs.xfaOff : 'off',
        fieldName: fieldName || '',
      });
    }
    if (name === 'svg' || name === 'path' || name === 'img' || name === 'canvas') stats.graphics += 1;
    if (typeof node.value === 'string') stats.text += ` ${node.value}`;
    if (attrs && typeof attrs === 'object') {
      if (typeof attrs.textContent === 'string') stats.text += ` ${attrs.textContent}`;
      const isAnchor = name === 'a';
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (typeof value !== 'string') continue;
        const lowerKey = key.toLowerCase();
        if (lowerKey === 'style') {
          if (/url\s*\(/i.test(value)) {
            attrs[key] = value.replace(
              /url\s*\(\s*(['"]?)(?:https?:|\/\/|ftp:|file:)[^)]*\)/gi,
              'none',
            );
          }
          continue;
        }
        const isResourceAttr =
          lowerKey === 'src' ||
          lowerKey === 'poster' ||
          lowerKey === 'data' ||
          lowerKey === 'background' ||
          lowerKey === 'xlink:href' ||
          lowerKey === 'href';
        if (!isResourceAttr) continue;
        if (isAnchor && lowerKey === 'href') continue;
        if (/^\s*(?:https?:|\/\/|ftp:|file:)/i.test(value)) delete attrs[key];
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, fieldName);
    }
  };
  visit(rootNode, '');
  return stats;
}

function cloneRaw(value) {
  return Array.isArray(value) ? value.slice() : value;
}

function valuesEqual(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }
  return a === b;
}

function typeOfField(data) {
  if (data.fieldType === 'Tx') return 'text';
  if (data.fieldType === 'Ch') return data.combo ? 'dropdown' : 'list';
  if (data.fieldType === 'Btn') return data.radioButton ? 'radio' : data.checkBox ? 'checkbox' : 'button';
  if (data.fieldType === 'Sig') return 'signature';
  return 'unknown';
}

/* ---------- Script worker manager (main thread side) ---------- */

class ScriptEngine {
  constructor(scripts) {
    this.scripts = Array.isArray(scripts) ? scripts : [];
    this.worker = null;
    this.ready = false;
    this.disposed = false;
    this.queue = Promise.resolve();
    this.nextId = 1;
    this.pending = new Map();
  }

  enqueue(task) {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  ensureWorker() {
    if (this.worker) return;
    const worker = new Worker(new URL('./pdf-js-worker.js', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.ready = false;
    worker.onmessage = (event) => {
      const msg = event.data || {};
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      pending.resolve(msg);
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      const error = new Error(event && event.message ? event.message : 'The script worker crashed.');
      error.code = 'WORKER_ERROR';
      this.terminateWith(error);
    };
    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      const error = new Error('The script worker returned an unreadable message.');
      error.code = 'WORKER_ERROR';
      this.terminateWith(error);
    };
  }

  terminateWith(error) {
    const worker = this.worker;
    this.worker = null;
    this.ready = false;
    try {
      worker?.terminate();
    } catch {
      /* ignore */
    }
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const pending of entries) pending.reject(error);
  }

  sendRaw(message, timeoutMs) {
    if (this.disposed) {
      const err = new Error('The script worker was closed.');
      err.code = 'WORKER_TERMINATED';
      return Promise.reject(err);
    }
    this.ensureWorker();
    const worker = this.worker;
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        const error = new Error(`Script exceeded the ${timeoutMs} ms wall-clock limit.`);
        error.code = 'TIMEOUT';
        this.terminateWith(error);
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        worker.postMessage({ ...message, id });
      } catch (error) {
        const pending = this.pending.get(id);
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async initDocument() {
    return this.enqueue(async () => {
      const out = { warnings: [], messages: [], initFieldValues: null, initFailed: null, timeout: false };
      if (this.disposed) return out;
      try {
        const res = await this.sendRaw({ type: 'init', scripts: this.scripts }, JS_LIMITS.WALL_TIMEOUT_MS);
        if (res && res.ok) {
          this.ready = true;
          out.warnings = Array.isArray(res.warnings) ? res.warnings : [];
          out.messages = Array.isArray(res.messages) ? res.messages : [];
          out.initFieldValues = res.fieldValues && typeof res.fieldValues === 'object' ? res.fieldValues : null;
        } else {
          out.initFailed = (res && res.error) || 'initialization failed';
        }
      } catch (error) {
        if (error && error.code === 'TIMEOUT') {
          out.timeout = true;
          out.initFailed = 'wall-clock timeout';
        } else {
          out.initFailed = errorMessage(error) || 'worker error';
        }
      }
      return out;
    });
  }

  runAction(request) {
    return this.enqueue(async () => {
      const out = {
        result: null,
        initWarnings: [],
        initMessages: [],
        initFieldValues: null,
        timeout: false,
        initFailed: null,
      };
      if (this.disposed) {
        out.result = { ok: false, errorKind: 'runtime', error: 'The script worker was closed.' };
        return out;
      }
      if (!this.ready) {
        try {
          const res = await this.sendRaw({ type: 'init', scripts: this.scripts }, JS_LIMITS.WALL_TIMEOUT_MS);
          if (res && res.ok) {
            this.ready = true;
            out.initWarnings = Array.isArray(res.warnings) ? res.warnings : [];
            out.initMessages = Array.isArray(res.messages) ? res.messages : [];
            out.initFieldValues = res.fieldValues && typeof res.fieldValues === 'object' ? res.fieldValues : null;
          } else {
            out.initFailed = (res && res.error) || 'initialization failed';
          }
        } catch (error) {
          if (error && error.code === 'TIMEOUT') {
            out.timeout = true;
            out.initFailed = 'wall-clock timeout';
          } else {
            out.initFailed = errorMessage(error) || 'worker error';
          }
        }
      }
      if (out.initFailed) return out;
      try {
        const res = await this.sendRaw({ type: 'action', request }, JS_LIMITS.WALL_TIMEOUT_MS);
        if (res && res.ok) {
          out.result = res.result;
        } else {
          out.result = { ok: false, errorKind: 'runtime', error: (res && res.error) || 'The script worker failed.' };
        }
      } catch (error) {
        if (error && error.code === 'TIMEOUT') {
          out.timeout = true;
        } else {
          out.result = { ok: false, errorKind: 'runtime', error: errorMessage(error) || 'worker error' };
        }
      }
      return out;
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const error = new Error('The script worker was closed.');
    error.code = 'WORKER_TERMINATED';
    this.terminateWith(error);
  }
}

/* ---------- Public API ---------- */

export async function openPdf(bytes, container, onChange) {
  if (typeof document === 'undefined') {
    throw new Error('PDF rendering requires a browser document.');
  }
  if (
    !container ||
    typeof container.replaceChildren !== 'function' ||
    typeof container.querySelector !== 'function' ||
    typeof container.addEventListener !== 'function'
  ) {
    throw new Error('A viewer container element is required to open a PDF.');
  }

  const sourceBytes = normalizePdfBytes(bytes);
  if (sourceBytes.byteLength === 0) {
    throw new Error('This file is empty (0 bytes). Choose a PDF file that contains at least one page.');
  }
  if (!hasPdfHeader(sourceBytes)) {
    throw new Error('This file is not a valid PDF document (no PDF header was found). Choose a PDF file saved in PDF format.');
  }

  const extractionBytes = sourceBytes.slice();
  container.replaceChildren();

  // Raw inspection first (pdf-lib): /AA scripts, /TU labels, XFA packets. This
  // also lets XFA-specific load failures report a clear XFA explanation.
  const extracted = await extractPdfActions(extractionBytes);
  const rawXfaPresent = Boolean(extracted.xfa && extracted.xfa.present);

  // Minimal hand-authored pure XFA files may omit the <xdp:xdp> wrapper packet
  // streams that PDF.js 4.10.38 expects. Normalize such packets in an in-memory
  // copy only (never the caller's bytes, never the source file).
  let pdfDataBytes = sourceBytes;
  if (rawXfaPresent && !(extracted.xfa && extracted.xfa.hasAcroFormFields)) {
    try {
      const normalized = await normalizeMinimalXfaPdf(extractionBytes);
      if (normalized && normalized.byteLength > 0) pdfDataBytes = normalized;
    } catch {
      /* fall through to the original bytes; load errors map to XFA_RENDER_ERROR */
    }
  }

  // getDocument transfers its data buffer to the PDF.js worker; keep a copy of
  // the loaded bytes for XFA datasets persistence (save()).
  const saveSourceBytes = pdfDataBytes.slice();

  let loadingTask = null;
  let pdfDoc = null;
  try {
    loadingTask = getDocument({
      data: pdfDataBytes,
      isEvalSupported: false,
      enableXfa: true,
      useSystemFonts: true,
      useWorkerFetch: false,
      verbosity: VerbosityLevel.ERRORS,
      CMapReaderFactory: BundledCMapReaderFactory,
      StandardFontDataFactory: BundledStandardFontDataFactory,
    });
    pdfDoc = await loadingTask.promise;
  } catch (error) {
    try {
      await loadingTask?.destroy();
    } catch {
      /* ignore cleanup failure */
    }
    const pw = error && error.name === 'PasswordException';
    if (rawXfaPresent && !pw && !/password/i.test(errorMessage(error))) {
      throw new Error(XFA_RENDER_ERROR);
    }
    throw toOpenError(error);
  }

  const disposeLoadedDocument = async () => {
    try {
      await pdfDoc.destroy();
    } catch {
      /* ignore cleanup failure */
    }
    try {
      await loadingTask?.destroy();
    } catch {
      /* ignore cleanup failure */
    }
  };

  let info = {};
  try {
    const metadata = await pdfDoc.getMetadata();
    info = (metadata && metadata.info) || {};
  } catch (error) {
    await disposeLoadedDocument();
    throw toOpenError(error);
  }

  try {
    // PDF.js opens PDFs that are encrypted with an empty user password (common
    // permission-protected government/HR forms) transparently. Only files that
    // actually require a password fail earlier with PasswordException. Keep
    // these documents readable/fillable in-session, but never try to serialize
    // an encrypted original: saving a copy is disabled with a clear reason.
    const encrypted = Boolean(info.EncryptFilterName);
    const certifiedFormFill = encrypted && certificationAllowsFormFill(saveSourceBytes);

    let fieldObjects = null;
    try {
      fieldObjects = await pdfDoc.getFieldObjects();
    } catch {
      fieldObjects = null;
    }
    const fieldObjectsHasEntries = Boolean(
      fieldObjects &&
        typeof fieldObjects === 'object' &&
        Object.values(fieldObjects).some((list) => Array.isArray(list) && list.length > 0),
    );

    let signatureDetected = info.IsSignaturesPresent === true;
    if (!signatureDetected && fieldObjectsHasEntries) {
      signatureDetected = Object.values(fieldObjects).some(
        (list) => Array.isArray(list) && list.some((field) => field && field.type === 'signature'),
      );
    }

    // XFA classification:
    //  - PDF.js builds XFA HTML only for pure XFA (/NeedsRendering + /XFA + no
    //    AcroForm fields): kind 'dynamic'.
    //  - XFA alongside AcroForm fields is 'hybrid': PDF.js renders the AcroForm
    //    view (no XFA HTML is produced) and edits are saved to AcroForm fields.
    //  - XFA present without AcroForm fields but no renderable XFA HTML is a
    //    clear unsupported error, never a blank page.
    const xfaPresent = Boolean(info.IsXFAPresent || rawXfaPresent);
    let xfaKind = 'none';
    if (xfaPresent) {
      if (pdfDoc.allXfaHtml) {
        xfaKind = 'dynamic';
      } else {
        const hasAcroFormFields = Boolean(
          (extracted.xfa && extracted.xfa.hasAcroFormFields) || info.IsAcroFormPresent || fieldObjectsHasEntries,
        );
        if (hasAcroFormFields) xfaKind = 'hybrid';
        else throw new Error(XFA_RENDER_ERROR);
      }
    }

    const pageCount = pdfDoc.numPages;
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      if (xfaKind === 'dynamic') throw new Error(XFA_RENDER_ERROR);
      throw new Error('This PDF does not contain any viewable pages. It may be damaged or have an unsupported form.');
    }

    const session = await createSession({
      pdfDoc,
      pdfDataBytes: saveSourceBytes,
      pageCount,
      signatureDetected,
      encrypted,
      certifiedFormFill,
      container,
      onChange,
      extracted,
      xfaKind,
    });
    return session;
  } catch (error) {
    await disposeLoadedDocument();
    throw error;
  }
}

async function createSession({
  pdfDoc,
  pdfDataBytes,
  pageCount,
  signatureDetected,
  encrypted,
  certifiedFormFill,
  container: host,
  onChange,
  extracted,
  xfaKind,
}) {
  const annotationStorage = pdfDoc.annotationStorage;
  const fields = new Map();
  const fieldList = [];
  const pageAnnotations = new Map();
  const xfaPages = new Map();
  const xfaControlsByPage = new Map();
  const xfaState = new Map(); // fieldName -> current raw value (XFA controls only)
  const xfaInitialState = new Map(); // fieldName -> initial value when first rendered
  const widgetIdToField = new Map();

  let destroyed = false;
  let root = null; // the single .pdf-page element
  let currentPage = 1;
  let lastScale = null;
  let renderedOnce = false;
  let renderGeneration = 0;
  const activeRenderTasks = new Set();
  let widgetEls = new Map(); // widget id -> DOM element (current page only)
  let elementInfo = new Map(); // DOM element -> { field, widget }
  let dirty = false;
  let editRevision = 0;
  const globalWarnings = [];
  const fieldWarnings = new Map(); // field name -> latest warning list from that field's actions
  const pendingInitMessages = [];
  let lastMessages = [];
  let lastMessagesSource = null; // field name that produced lastMessages, or '__document__'
  const pendingCommits = new Set();

  function addGlobalWarning(text) {
    const msg = String(text || '').trim();
    if (!msg) return;
    if (globalWarnings.includes(msg)) return;
    if (globalWarnings.length >= 100) return;
    globalWarnings.push(msg);
  }

  function currentWarnings() {
    const out = globalWarnings.slice();
    for (const list of fieldWarnings.values()) {
      for (const w of list) if (!out.includes(w)) out.push(w);
    }
    return out;
  }

  // Byte-level action/dataset extraction (pdf-lib) cannot read encrypted
  // streams; PDF.js still renders the decrypted document. Do not surface the
  // extraction warning as if the document were broken: report the encryption
  // limitation and disable saving instead.
  if (!encrypted) {
    for (const w of extracted.warnings || []) addGlobalWarning(w);
  }

  const encryptedSaveReason = encrypted ? ENCRYPTED_SAVE_REASON : null;
  const signedSaveReason = signatureDetected ? SIGNED_SAVE_REASON : null;
  // Certification signatures with DocMDP P=2/3 permit form filling. For
  // encrypted pure-XFA forms this allows the PDF.js encrypted round trip (with
  // its own preflight below) while other signed documents stay blocked.
  const certAllowsEncryptedDynamicSave = Boolean(encrypted && certifiedFormFill && xfaKind === 'dynamic');
  const blockingSignedReason = signedSaveReason && !certAllowsEncryptedDynamicSave ? signedSaveReason : null;
  const readOnlySaveReason = encryptedSaveReason || blockingSignedReason;
  let xfaStatus;
  if (xfaKind === 'dynamic') {
    // Encrypted pure-XFA save eligibility is decided by the encrypted
    // persistence preflight below, not by the blanket encryption reason.
    const saveReason = encrypted
      ? blockingSignedReason
      : blockingSignedReason ||
        (extracted.xfa && extracted.xfa.hasDatasets ? null : XFA_NO_DATASETS_REASON);
    xfaStatus = { kind: 'dynamic', supported: true, canSave: !saveReason, divergenceWarnings: [] };
    if (saveReason) xfaStatus.saveDisabledReason = saveReason;
    if (certAllowsEncryptedDynamicSave) addGlobalWarning(CERTIFIED_FILL_WARNING);
  } else if (xfaKind === 'hybrid') {
    xfaStatus = {
      kind: 'hybrid',
      supported: true,
      canSave: !readOnlySaveReason,
      message: HYBRID_XFA_MESSAGE,
      divergenceWarnings: [HYBRID_XFA_WARNING],
    };
    if (readOnlySaveReason) xfaStatus.saveDisabledReason = readOnlySaveReason;
    addGlobalWarning(HYBRID_XFA_WARNING);
  } else {
    xfaStatus = { kind: 'none', supported: true, canSave: !readOnlySaveReason, divergenceWarnings: [] };
    if (readOnlySaveReason) xfaStatus.saveDisabledReason = readOnlySaveReason;
  }
  if (!xfaStatus.canSave && xfaStatus.saveDisabledReason) addGlobalWarning(xfaStatus.saveDisabledReason);

  function snapshotXfa() {
    const copy = {
      kind: xfaStatus.kind,
      supported: xfaStatus.supported,
      canSave: xfaStatus.canSave,
      divergenceWarnings: xfaStatus.divergenceWarnings.slice(),
    };
    if (xfaStatus.message !== undefined) copy.message = xfaStatus.message;
    if (xfaStatus.saveDisabledReason !== undefined) copy.saveDisabledReason = xfaStatus.saveDisabledReason;
    return copy;
  }

  let engine = null;
  const hasAnyScript =
    (extracted.docScripts && extracted.docScripts.length > 0) ||
    Object.values(extracted.fields || {}).some((entry) => entry && entry.actions && Object.keys(entry.actions).length > 0);

  function ensureEngine() {
    if (!engine) engine = new ScriptEngine(extracted.docScripts || []);
    return engine;
  }

  /* ---------- Build field model from PDF.js annotations + extracted actions ---------- */

  function registerAnnotation(pageNumber, data) {
    if (!data || data.fieldType === undefined) return;
    const name = typeof data.fieldName === 'string' && data.fieldName !== '' ? data.fieldName : `field_${data.id}`;
    let field = fields.get(name);
    if (!field) {
      const rawEntry = (extracted.fields && extracted.fields[name]) || null;
      field = {
        name,
        label: deriveFieldLabel(rawEntry && rawEntry.label, name),
        type: typeOfField(data),
        required: false,
        readOnly: true,
        page: pageNumber,
        order: fieldList.length,
        widgets: [],
        actions: (rawEntry && rawEntry.actions) || {},
        raw: '',
        accepted: '',
        initialAccepted: '',
        display: '',
        displayComputed: false,
        error: null,
        pendingInput: false,
        touched: false,
        revision: 0,
        commitToken: 0,
        commitScheduled: false,
        commitTimer: null,
      };
      fields.set(name, field);
      fieldList.push(field);
    }
    const widget = {
      id: String(data.id),
      page: pageNumber,
      exportValue: data.exportValue,
      buttonValue: data.buttonValue,
      data,
    };
    field.widgets.push(widget);
    widgetIdToField.set(widget.id, { field, widget });
    if (data.required) field.required = true;
    field.readOnly = field.readOnly && Boolean(data.readOnly);
  }

  function finalizeField(field) {
    const w0 = field.widgets[0];
    const d0 = w0.data;
    let initial;
    switch (field.type) {
      case 'text':
        initial = String(d0.fieldValue ?? '');
        break;
      case 'checkbox':
        initial = field.widgets.some((w) => w.data.fieldValue === w.data.exportValue);
        break;
      case 'radio': {
        const fv = d0.fieldValue;
        initial = field.widgets.some((w) => w.buttonValue === fv) ? fv : '';
        break;
      }
      case 'dropdown': {
        const fv = d0.fieldValue;
        initial = Array.isArray(fv) ? fv[0] ?? '' : fv ?? '';
        break;
      }
      case 'list': {
        const fv = d0.fieldValue;
        const multi = field.widgets.some((w) => w.data.multiSelect);
        if (multi) initial = Array.isArray(fv) ? fv.slice() : fv ? [fv] : [];
        else initial = Array.isArray(fv) ? fv[0] ?? '' : fv ?? '';
        break;
      }
      default:
        initial = '';
        break;
    }
    field.raw = cloneRaw(initial);
    field.accepted = cloneRaw(initial);
    field.initialAccepted = cloneRaw(initial);
    field.display = displayForRaw(field, initial);
    field.displayComputed = !field.actions.format;
  }

  const pageProxyCache = new Map();
  async function getPageProxy(n) {
    if (pageProxyCache.has(n)) return pageProxyCache.get(n);
    const promise = pdfDoc.getPage(n);
    pageProxyCache.set(n, promise);
    try {
      return await promise;
    } catch (error) {
      pageProxyCache.delete(n);
      throw error;
    }
  }

  if (xfaKind === 'dynamic') {
    // Pure XFA: PDF.js provided one rendered XFA page per PDF page. Validate
    // every page is layout-complete before reporting the document as opened.
    let totalControls = 0;
    let totalGraphics = 0;
    let allText = '';
    const xfaDatasetValues = (extracted.xfa && extracted.xfa.datasetValues) || Object.create(null);
    let xfaAllControlsMapped = true;
    let xfaControlCountMismatch = false;
    for (let n = 1; n <= pageCount; n += 1) {
      try {
        const page = await getPageProxy(n);
        const xfaPage = await page.getXfa();
        const style = xfaPage && xfaPage.attributes && xfaPage.attributes.style;
        const width = style ? parseInt(style.width, 10) : NaN;
        const height = style ? parseInt(style.height, 10) : NaN;
        const hasContent = Boolean(
          xfaPage && ((Array.isArray(xfaPage.children) && xfaPage.children.length > 0) || xfaPage.value),
        );
        if (!xfaPage || !hasContent || !Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
          throw new Error('XFA page layout is unavailable.');
        }
        const probe = getXfaPageViewport(xfaPage, { scale: 1 }).clone({ dontFlip: true });
        if (!probe || !Number.isFinite(probe.width) || !Number.isFinite(probe.height) || probe.width <= 0 || probe.height <= 0) {
          throw new Error('XFA page viewport is unavailable.');
        }
        const stats = prepareXfaHtmlTree(xfaPage);
        totalControls += stats.controls;
        totalGraphics += stats.graphics;
        allText += stats.text;
        xfaPages.set(n, xfaPage);
        xfaControlsByPage.set(n, stats.controlsMeta);
        for (const meta of stats.controlsMeta) {
          if (!meta.fieldName || !Object.prototype.hasOwnProperty.call(xfaDatasetValues, meta.fieldName)) {
            xfaAllControlsMapped = false;
          }
        }
      } catch {
        throw new Error(XFA_RENDER_ERROR);
      }
    }
    if (totalControls === 0 && /adobe acrobat reader|please open this form/i.test(allText)) {
      throw new Error(XFA_PLACEHOLDER_ERROR);
    }
    if (totalControls === 0 && totalGraphics === 0 && allText.trim() === '') {
      throw new Error(XFA_RENDER_ERROR);
    }
    if (xfaKind === 'dynamic' && xfaStatus.canSave && totalControls === 0) {
      xfaStatus.canSave = false;
      xfaStatus.saveDisabledReason = XFA_NO_EDITABLE_FIELDS_REASON;
      addGlobalWarning(XFA_NO_EDITABLE_FIELDS_REASON);
    }
    if (xfaStatus.canSave && totalControls > 0) {
      const probe = encrypted
        ? await probeEncryptedXfaPersistence(pdfDataBytes)
        : await probeDynamicXfaPersistence({
            pdfBytes: pdfDataBytes,
            controlsByPage: xfaControlsByPage,
            originalXml: (extracted.xfa && extracted.xfa.datasetsXml) || '',
            datasetValues: xfaDatasetValues,
          });
      if (!probe.ok) {
        const reason = encrypted ? ENCRYPTED_XFA_UNPERSISTABLE_REASON : XFA_UNPERSISTABLE_REASON;
        xfaStatus.canSave = false;
        xfaStatus.saveDisabledReason = reason;
        addGlobalWarning(reason);
      }
    }
  } else {
    // Fetch annotations for every page once so the field model is complete before
    // the first render (validation, calculations, labels and required flags).
    for (let n = 1; n <= pageCount; n += 1) {
      try {
        const page = await getPageProxy(n);
        const annotations = await page.getAnnotations({ intent: 'display' });
        const list = Array.isArray(annotations) ? annotations : [];
        pageAnnotations.set(n, { annotations: list });
        for (const data of list) registerAnnotation(n, data);
      } catch (error) {
        pageAnnotations.set(n, { error });
      }
    }
    for (const field of fieldList) finalizeField(field);
  }

  /* ---------- Helper functions ---------- */

  function displayForRaw(field, raw) {
    if (Array.isArray(raw)) return raw.join(', ');
    if (field.type === 'checkbox') return raw ? 'On' : 'Off';
    return raw === undefined || raw === null ? '' : String(raw);
  }

  function scriptValueFor(field, raw) {
    switch (field.type) {
      case 'text':
      case 'dropdown':
      case 'radio':
        return raw === undefined || raw === null ? '' : String(raw);
      case 'list':
        return Array.isArray(raw) ? raw.map(String) : raw === undefined || raw === null ? '' : String(raw);
      case 'checkbox': {
        if (typeof raw === 'boolean') {
          const ev = field.widgets[0] && field.widgets[0].exportValue;
          return raw ? (ev && ev !== 'Off' ? String(ev) : 'On') : 'Off';
        }
        return String(raw ?? 'Off');
      }
      default:
        return raw === undefined || raw === null ? '' : String(raw);
    }
  }

  function coerceScriptValue(field, value, fallback) {
    switch (field.type) {
      case 'text':
      case 'radio':
      case 'dropdown':
        return value === undefined || value === null ? '' : String(value);
      case 'list': {
        const multi = field.widgets.some((w) => w.data.multiSelect);
        if (Array.isArray(value)) return value.map(String);
        if (value === undefined || value === null || value === '') return multi ? [] : '';
        return multi ? [String(value)] : String(value);
      }
      case 'checkbox': {
        if (typeof value === 'boolean') return value;
        if (typeof value === 'number') return value !== 0;
        if (typeof value === 'string') {
          const t = value.trim().toLowerCase();
          return !(t === '' || t === 'off' || t === 'false' || t === '0' || t === 'no');
        }
        return Boolean(value);
      }
      default:
        return value === undefined || fallback === undefined ? value : fallback;
    }
  }

  function fieldValuesSnapshot(overrideField = null, overrideRaw = undefined) {
    const snapshot = Object.create(null);
    for (const field of fieldList) {
      if (field === overrideField) snapshot[field.name] = scriptValueFor(field, overrideRaw);
      else snapshot[field.name] = scriptValueFor(field, field.accepted);
    }
    return snapshot;
  }

  function isFieldEmpty(field, raw) {
    switch (field.type) {
      case 'text':
        return String(raw ?? '').trim() === '';
      case 'checkbox':
        return !raw;
      case 'radio':
      case 'dropdown':
        return raw === '' || raw === null || raw === undefined;
      case 'list':
        if (Array.isArray(raw)) return raw.filter((v) => String(v ?? '') !== '').length === 0;
        return raw === '' || raw === null || raw === undefined;
      default:
        return false;
    }
  }

  function writeStorage(field, raw) {
    try {
      switch (field.type) {
        case 'text':
          for (const w of field.widgets) {
            const entry = { value: raw === undefined || raw === null ? '' : String(raw) };
            if (field.displayComputed && field.display !== undefined && field.display !== null) {
              entry.formattedValue = String(field.display);
            }
            annotationStorage.setValue(w.id, entry);
          }
          break;
        case 'checkbox':
          for (const w of field.widgets) annotationStorage.setValue(w.id, { value: Boolean(raw) });
          break;
        case 'radio':
          for (const w of field.widgets) annotationStorage.setValue(w.id, { value: raw === w.buttonValue });
          break;
        case 'dropdown':
          for (const w of field.widgets) {
            annotationStorage.setValue(w.id, { value: raw === undefined || raw === null ? '' : String(raw) });
          }
          break;
        case 'list':
          for (const w of field.widgets) {
            annotationStorage.setValue(w.id, { value: Array.isArray(raw) ? raw.slice() : raw === undefined || raw === null || raw === '' ? [] : [String(raw)] });
          }
          break;
        default:
          break;
      }
    } catch {
      /* storage failures are non-fatal here; save() will report serialization errors */
    }
  }

  function errorsList() {
    const out = [];
    for (const field of fieldList) {
      if (field.error) out.push({ field: field.name, message: field.error });
    }
    return out;
  }

  function emitChange(messages) {
    if (destroyed || typeof onChange !== 'function') return;
    if (messages !== undefined) {
      lastMessages = Array.isArray(messages) ? messages.slice() : [];
      lastMessagesSource = '__document__';
    }
    const info = {
      dirty,
      errors: errorsList(),
      warnings: currentWarnings(),
      messages: pendingInitMessages.length > 0 ? pendingInitMessages.concat(lastMessages) : lastMessages.slice(),
      page: currentPage,
      pageCount,
      canSave: xfaStatus.canSave,
      saveDisabledReason: xfaStatus.saveDisabledReason || null,
      xfa: snapshotXfa(),
    };
    pendingInitMessages.length = 0;
    try {
      onChange(info);
    } catch (error) {
      console.error('PDF change callback failed.', error);
    }
  }

  function newBatch() {
    return {
      messages: [],
      warningsByField: new Map(),
      assigned: new Set(),
      startGlobalWarnings: globalWarnings.length,
      sourceField: undefined, // set to a field name for per-field commits, null for document-wide validation
    };
  }

  function applyBatchMessages(batch) {
    const source = batch.sourceField;
    if (batch.messages.length > 0) {
      lastMessages = batch.messages.slice();
      lastMessagesSource = typeof source === 'string' ? source : '__document__';
      return;
    }
    // An older field's commit finishing after another field's rejection must not
    // clear the newer rejection message. Only the same field (or a document-wide
    // validation/save pass) may clear an empty message list.
    if (source === null) {
      lastMessages = [];
      lastMessagesSource = null;
    } else if (typeof source === 'string' && lastMessagesSource === source) {
      lastMessages = [];
      lastMessagesSource = null;
    }
  }

  function clearOwnMessages(field) {
    if (lastMessagesSource === null || lastMessagesSource === '__document__' || lastMessagesSource === field.name) {
      lastMessages = [];
      lastMessagesSource = null;
    }
  }

  function ensureWarningEntry(batch, fieldName) {
    const key = fieldName || '__global__';
    if (!batch.warningsByField.has(key)) batch.warningsByField.set(key, []);
    return batch.warningsByField.get(key);
  }

  function recordBatchWarning(batch, fieldName, text) {
    const msg = String(text || '').trim();
    if (!msg) return;
    const list = ensureWarningEntry(batch, fieldName);
    if (!list.includes(msg) && list.length < 20) list.push(msg);
  }

  function applyBatchWarnings(batch) {
    for (const [key, list] of batch.warningsByField) {
      if (key === '__global__') {
        for (const w of list) addGlobalWarning(w);
      } else {
        fieldWarnings.set(key, list.slice());
      }
    }
  }

  function batchHasNotice(batch) {
    if (batch.messages.length > 0) return true;
    if (batch.startGlobalWarnings !== globalWarnings.length) return true;
    if (pendingInitMessages.length > 0) return true;
    for (const list of batch.warningsByField.values()) if (list.length > 0) return true;
    return false;
  }

  function pushBatchMessages(batch, messages) {
    if (!Array.isArray(messages)) return;
    for (const msg of messages) {
      if (typeof msg === 'string' && batch.messages.length < 200) batch.messages.push(msg);
    }
  }

  function emitBatch(batch) {
    applyBatchWarnings(batch);
    applyBatchMessages(batch);
    emitChange();
  }

  /* ---------- Script execution (bounded worker) ---------- */

  async function runScript(kind, fieldName, code, value, fieldValues, batch) {
    if (destroyed) return { status: 'warning', messages: [] };
    if (typeof code !== 'string' || code.trim() === '') {
      return { status: 'ok', value, rc: true, messages: [], errorMessage: null };
    }
    const warn = (text) => {
      ensureWarningEntry(batch, fieldName);
      recordBatchWarning(batch, fieldName, text);
    };
    const labelText = fieldName ? ` for field "${fieldName}"` : '';
    ensureWarningEntry(batch, fieldName);
    if (code.length > JS_LIMITS.MAX_SCRIPT_CHARS) {
      warn(
        `The ${kind} script${labelText} is ${code.length} characters, above the ${JS_LIMITS.MAX_SCRIPT_CHARS}-character script limit; it was skipped and its result is unverified.`,
      );
      return { status: 'warning', messages: [] };
    }
    const scriptEngine = ensureEngine();
    let response;
    try {
      response = await scriptEngine.runAction({
        kind,
        field: fieldName,
        code,
        value,
        fieldValues: fieldValues || Object.create(null),
      });
    } catch (error) {
      if (destroyed) return { status: 'warning', messages: [] };
      warn(
        `The ${kind} script${labelText} could not be run (${errorMessage(error) || 'worker error'}); its result is unverified.`,
      );
      return { status: 'warning', messages: [] };
    }
    if (destroyed) return { status: 'warning', messages: [] };

    for (const w of response.initWarnings || []) addGlobalWarning(w);
    for (const m of response.initMessages || []) {
      if (typeof m === 'string' && pendingInitMessages.length < 200) pendingInitMessages.push(m);
    }
    if (response.initFieldValues) applyInitFieldValues(response.initFieldValues);

    if (response.initFailed) {
      if (response.timeout) {
        warn(
          `Document-level JavaScript exceeded the ${JS_LIMITS.WALL_TIMEOUT_MS} ms wall-clock limit during initialization and the worker was terminated; the ${kind} script${labelText} was not run and its result is unverified.`,
        );
      } else {
        warn(
          `Document-level JavaScript could not be initialized (${response.initFailed}); the ${kind} script${labelText} was not run and its result is unverified.`,
        );
      }
      return { status: 'warning', messages: [] };
    }
    if (response.timeout) {
      warn(
        `The ${kind} script${labelText} exceeded the ${JS_LIMITS.WALL_TIMEOUT_MS} ms wall-clock limit and the worker was terminated; its result is unverified.`,
      );
      return { status: 'warning', messages: [] };
    }
    const res = response.result;
    if (!res) {
      warn(`The ${kind} script${labelText} could not be run; its result is unverified.`);
      return { status: 'warning', messages: [] };
    }
    if (!res.ok) {
      const kindWord =
        res.errorKind === 'limit'
          ? 'the execution limit'
          : res.errorKind === 'unsupported'
            ? 'an unsupported JavaScript feature'
            : 'a script error';
      if (res.threw && Array.isArray(res.messages)) pushBatchMessages(batch, res.messages);
      const detail = String(res.error || 'unknown error').replace(/\.+$/, '');
      warn(
        `The ${kind} script${labelText} stopped because of ${kindWord}: ${detail}. Its result is unverified.`,
      );
      return { status: 'warning', messages: [] };
    }
    const applied = applyScriptAssignments(res.fieldValues, fieldName, batch);
    return {
      status: 'ok',
      value: res.value,
      rc: res.rc !== false,
      messages: Array.isArray(res.messages) ? res.messages : [],
      errorMessage: res.errorMessage || null,
      selfAssignment: applied.self,
    };
  }

  /** Applies `this.getField(name).value = ...` side effects to other fields. */
  function applyScriptAssignments(assignments, actingFieldName, batch) {
    let self;
    if (!assignments || typeof assignments !== 'object') return { self };
    for (const [name, value] of Object.entries(assignments)) {
      if (name === actingFieldName) {
        self = value;
        continue;
      }
      const target = fields.get(name);
      if (!target) continue;
      if (target.type === 'button' || target.type === 'signature' || target.type === 'unknown') continue;
      target.accepted = cloneRaw(coerceScriptValue(target, value, target.accepted));
      target.raw = cloneRaw(target.accepted);
      target.error = null;
      target.pendingInput = false;
      target.touched = true;
      if (!target.actions.format) {
        target.display = displayForRaw(target, target.accepted);
        target.displayComputed = true;
      }
      writeStorage(target, target.accepted);
      batch.assigned.add(target);
    }
    return { self };
  }

  /** Applies field values assigned by top-level document scripts at open. */
  function applyInitFieldValues(assignments) {
    if (!assignments || typeof assignments !== 'object') return;
    for (const [name, value] of Object.entries(assignments)) {
      const target = fields.get(name);
      if (!target) continue;
      if (target.type === 'button' || target.type === 'signature' || target.type === 'unknown') continue;
      target.accepted = cloneRaw(coerceScriptValue(target, value, target.accepted));
      target.raw = cloneRaw(target.accepted);
      target.touched = true;
      if (!target.actions.format) {
        target.display = displayForRaw(target, target.accepted);
        target.displayComputed = true;
      }
      writeStorage(target, target.accepted);
    }
  }

  function rejectionFromResult(r, fallback) {
    const msg =
      (r && r.errorMessage) ||
      (r && Array.isArray(r.messages) && r.messages.length > 0 ? r.messages[0] : '') ||
      fallback;
    return { ok: false, message: String(msg) };
  }

  async function evaluateCandidate(field, rawInput, batch) {
    let candidate = cloneRaw(rawInput);
    const run = async (kind, code) => {
      const r = await runScript(
        kind,
        field.name,
        code,
        scriptValueFor(field, candidate),
        fieldValuesSnapshot(field, candidate),
        batch,
      );
      pushBatchMessages(batch, r.messages);
      return r;
    };
    const applySelf = (r, value) => {
      let next = value;
      if (r.status === 'ok' && r.selfAssignment !== undefined) {
        next = coerceScriptValue(field, r.selfAssignment, next);
      }
      return next;
    };
    const rejectWith = (r, fallback) => {
      const rejection = rejectionFromResult(r, fallback);
      if (!batch.messages.includes(rejection.message)) batch.messages.push(rejection.message);
      return rejection;
    };

    if (field.actions.keystroke) {
      const r = await run('keystroke', field.actions.keystroke);
      if (r.status === 'ok') {
        if (!r.rc) return rejectWith(r, `The value entered in "${field.label}" is not valid.`);
        candidate = coerceScriptValue(field, r.value, candidate);
        candidate = applySelf(r, candidate);
      }
    }

    if (isFieldEmpty(field, candidate) && field.required) {
      const msg =
        field.type === 'checkbox' ? `${field.label} must be checked.` : `${field.label} is required.`;
      if (!batch.messages.includes(msg)) batch.messages.push(msg);
      return { ok: false, message: msg };
    }

    if (field.actions.validate) {
      const r = await run('validate', field.actions.validate);
      if (r.status === 'ok') {
        if (!r.rc) return rejectWith(r, `The value entered in "${field.label}" is not valid.`);
        candidate = coerceScriptValue(field, r.value, candidate);
        candidate = applySelf(r, candidate);
      }
    }

    if (field.actions.blur) {
      const r = await run('blur', field.actions.blur);
      if (r.status === 'ok') {
        if (!r.rc) return rejectWith(r, `The value entered in "${field.label}" is not valid.`);
        candidate = coerceScriptValue(field, r.value, candidate);
        candidate = applySelf(r, candidate);
      }
    }

    return { ok: true, value: candidate };
  }

  function acceptField(field, value) {
    field.accepted = cloneRaw(value);
    field.raw = cloneRaw(value);
    field.error = null;
    field.pendingInput = false;
    field.touched = true;
    if (!field.actions.format) {
      field.display = displayForRaw(field, field.accepted);
      field.displayComputed = true;
    }
    writeStorage(field, field.accepted);
  }

  function rejectField(field, raw, message) {
    field.raw = cloneRaw(raw);
    field.error = String(message || 'The value entered is not valid.');
    field.pendingInput = false;
    // Keep the last accepted value (and its formatted display) in storage so the
    // rejected text is never persisted; the DOM keeps raw for correction.
    writeStorage(field, field.accepted);
  }

  function calcRank(field) {
    const order = extracted.calcOrder || [];
    const idx = order.indexOf(field.name);
    return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
  }

  async function recalculateAll(batch, isStale) {
    const calcFields = fieldList
      .filter((f) => f.actions && f.actions.calculate)
      .sort((a, b) => calcRank(a) - calcRank(b) || a.order - b.order);
    const changed = [];
    for (const cf of calcFields) {
      if (isStale && isStale()) return { changed, stale: true };
      const r = await runScript(
        'calculate',
        cf.name,
        cf.actions.calculate,
        scriptValueFor(cf, cf.accepted),
        fieldValuesSnapshot(cf),
        batch,
      );
      pushBatchMessages(batch, r.messages);
      if (isStale && isStale()) return { changed, stale: true };
      if (r.status === 'ok') {
        const rawOut = r.selfAssignment !== undefined ? r.selfAssignment : r.value;
        const newValue = coerceScriptValue(cf, rawOut, cf.accepted);
        if (!valuesEqual(newValue, cf.accepted)) {
          cf.accepted = cloneRaw(newValue);
          cf.touched = true;
          changed.push(cf);
        }
      }
    }
    return { changed, stale: false };
  }

  async function formatField(field, batch) {
    if (!field.actions.format) {
      field.display = displayForRaw(field, field.accepted);
      field.displayComputed = true;
      return;
    }
    const r = await runScript(
      'format',
      field.name,
      field.actions.format,
      scriptValueFor(field, field.accepted),
      fieldValuesSnapshot(field),
      batch,
    );
    pushBatchMessages(batch, r.messages);
    if (r.status === 'ok') {
      const out = r.selfAssignment !== undefined ? r.selfAssignment : r.value;
      field.display = out === undefined || out === null ? '' : String(out);
    } else {
      field.display = displayForRaw(field, field.accepted);
    }
    field.displayComputed = true;
    if (field.type === 'text' && field.touched) {
      writeStorage(field, field.accepted);
    }
  }

  function dedupeFields(list) {
    const seen = new Set();
    const out = [];
    for (const f of list) {
      if (!f || seen.has(f)) continue;
      seen.add(f);
      out.push(f);
    }
    return out;
  }

  /* ---------- DOM state sync ---------- */

  function readDomRaw(field) {
    switch (field.type) {
      case 'text': {
        const w = field.widgets.find((x) => widgetEls.has(x.id));
        if (!w) return field.raw;
        return widgetEls.get(w.id).value;
      }
      case 'checkbox': {
        const w = field.widgets.find((x) => widgetEls.has(x.id));
        if (!w) return field.raw;
        return Boolean(widgetEls.get(w.id).checked);
      }
      case 'radio': {
        let found = null;
        let any = false;
        for (const w of field.widgets) {
          const el = widgetEls.get(w.id);
          if (!el) continue;
          any = true;
          if (el.checked) {
            found = w.buttonValue;
            break;
          }
        }
        return any ? found ?? '' : field.raw;
      }
      case 'dropdown': {
        const w = field.widgets.find((x) => widgetEls.has(x.id));
        if (!w) return field.raw;
        const v = widgetEls.get(w.id).value;
        return v === ' ' ? '' : v;
      }
      case 'list': {
        const w = field.widgets.find((x) => widgetEls.has(x.id));
        if (!w) return field.raw;
        const el = widgetEls.get(w.id);
        return Array.from(el.selectedOptions)
          .map((o) => o.value)
          .filter((v) => v !== ' ');
      }
      default:
        return field.raw;
    }
  }

  function applyValueToElement(field, widget, el, active) {
    switch (field.type) {
      case 'text': {
        const show = field.error
          ? String(field.raw ?? '')
          : String(field.display ?? field.raw ?? '');
        if (el.value !== show) el.value = show;
        break;
      }
      case 'checkbox': {
        const checked = Boolean(field.raw);
        if (el.checked !== checked) el.checked = checked;
        break;
      }
      case 'radio': {
        const on = field.raw === widget.buttonValue;
        if (el.checked !== on) el.checked = on;
        break;
      }
      case 'dropdown': {
        const rawStr = field.raw === undefined || field.raw === null ? '' : String(field.raw);
        let target = rawStr;
        if (target === '') {
          const placeholder = Array.from(el.options).find((o) => o.value === ' ' || o.value === '');
          if (placeholder) target = placeholder.value;
        }
        if (rawStr === '' && target === '') {
          if (el.selectedIndex !== -1) el.selectedIndex = -1;
        } else if (el.value !== target) {
          const has = Array.from(el.options).some((o) => o.value === target);
          if (has) el.value = target;
          else el.selectedIndex = -1;
        }
        break;
      }
      case 'list': {
        const vals = Array.isArray(field.raw)
          ? field.raw.map(String)
          : field.raw === undefined || field.raw === null || field.raw === ''
            ? []
            : [String(field.raw)];
        const set = new Set(vals);
        for (const opt of el.options) {
          const on = set.has(opt.value);
          if (opt.selected !== on) opt.selected = on;
        }
        break;
      }
      default:
        break;
    }
  }

  function applyFieldsToDomWith(fieldsToApply, els) {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    for (const field of fieldsToApply) {
      if (!field) continue;
      for (const widget of field.widgets) {
        const el = els.get(widget.id);
        if (!el) continue;
        if (field.label) el.setAttribute('aria-label', field.label);
        applyValueToElement(field, widget, el, active);
        if (field.error) {
          el.setAttribute('aria-invalid', 'true');
          el.classList.add('pdf-field-invalid');
        } else {
          el.removeAttribute('aria-invalid');
          el.classList.remove('pdf-field-invalid');
        }
      }
    }
  }

  function applyFieldsToCurrentDom(fieldsToApply) {
    applyFieldsToDomWith(fieldsToApply || fieldList, widgetEls);
  }

  function collectElements(layerEl) {
    const els = new Map();
    if (!layerEl) return els;
    for (const el of layerEl.querySelectorAll('[data-element-id]')) {
      const id = el.getAttribute('data-element-id');
      if (id) els.set(id, el);
    }
    return els;
  }

  function rebuildElementInfo(els) {
    elementInfo = new Map();
    for (const [id, el] of els) {
      const entry = widgetIdToField.get(id);
      if (entry) elementInfo.set(el, entry);
    }
  }

  // XFA HTML controls have no stable accessible names in PDF.js 4.10.38
  // (aria-label is null); derive them from the caption/label text or the XFA
  // field name after every render.
  function decorateXfaLayer(layerDiv) {
    if (!layerDiv) return;
    for (const el of layerDiv.querySelectorAll('input, textarea, select')) {
      const existing = el.getAttribute('aria-label');
      if (existing && existing.trim()) continue;
      let label = '';
      const fieldWrap = typeof el.closest === 'function' ? el.closest('.xfaField') : null;
      if (fieldWrap) {
        const captionEl = fieldWrap.querySelector('.xfaCaption, .xfaCaptionForCheckButton');
        if (captionEl && !captionEl.contains(el)) {
          label = String(captionEl.textContent || '').replace(/\s+/g, ' ').trim();
        }
        if (!label) {
          const labelEl = fieldWrap.querySelector('.xfaLabel');
          if (labelEl && !labelEl.contains(el)) {
            label = String(labelEl.textContent || '').replace(/\s+/g, ' ').trim();
          }
        }
        if (!label) {
          const xfaName = fieldWrap.getAttribute('xfaname') || fieldWrap.getAttribute('xfaName') || '';
          if (xfaName) label = humanizeFieldName(xfaName);
        }
      }
      if (!label) {
        const rawName =
          el.getAttribute('dataid') ||
          el.getAttribute('dataId') ||
          el.getAttribute('fieldid') ||
          el.getAttribute('name') ||
          '';
        label = humanizeFieldName(String(rawName).replace(/\d+$/, ''));
      }
      if (!label) {
        label =
          el.tagName === 'SELECT'
            ? 'XFA choice field'
            : el.tagName === 'TEXTAREA'
              ? 'XFA text area'
              : el.type === 'checkbox'
                ? 'XFA checkbox'
                : el.type === 'radio'
                  ? 'XFA radio button'
                  : 'XFA text field';
      }
      el.setAttribute('aria-label', label);
    }
  }

  /* ---------- XFA field state (pure dynamic XFA) ---------- */

  function xfaDatasetTruthy(value) {
    return !/^(|0|false|off|no)$/i.test(String(value === undefined || value === null ? '' : value).trim());
  }

  // XFA field names are not unique per document (e.g. several subforms can
  // each contain a DOBYear control), so session state is keyed per control
  // instance by field name + PDF.js dataId.
  function xfaControlKey(meta) {
    return `${meta.fieldName}||${meta.dataId || ''}`;
  }

  function readXfaControlValue(el, meta) {
    if (meta.tag === 'input' && (meta.type === 'checkbox' || meta.type === 'radio')) return Boolean(el.checked);
    return el.value;
  }

  /** Applies the session's XFA field state to freshly rendered controls; seeds state from datasets on first use. */
  function applyXfaStateToLayer(layerEl, metaList) {
    if (!layerEl || !Array.isArray(metaList)) return;
    const els = layerEl.querySelectorAll('input, textarea, select');
    if (els.length !== metaList.length) return;
    const datasetValues = (extracted.xfa && extracted.xfa.datasetValues) || Object.create(null);
    for (let i = 0; i < metaList.length; i += 1) {
      const meta = metaList[i];
      const el = els[i];
      if (!meta || !el || !meta.fieldName) continue;
      const key = xfaControlKey(meta);
      if (!xfaState.has(key)) {
        // PDF.js's XFA layout already binds text/select/textarea initial values
        // correctly (including duplicate dataset leaf names). Seed from the
        // rendered DOM, then apply two narrow dataset-driven display fixes:
        //  - checkbox/radio states when the field maps to one unique boolean leaf
        //  - date controls that PDF.js rendered as a raw JavaScript Date string
        let initial = readXfaControlValue(el, meta);
        if (Object.prototype.hasOwnProperty.call(datasetValues, meta.fieldName)) {
          const raw = String(datasetValues[meta.fieldName] ?? '');
          if (meta.tag === 'input' && (meta.type === 'checkbox' || meta.type === 'radio')) {
            if (/^(1|0|true|false|on|off|yes|no)$/i.test(raw.trim())) initial = xfaDatasetTruthy(raw);
          } else if (meta.tag === 'textarea' || meta.tag === 'select' || (meta.tag === 'input' && meta.type === 'text')) {
            // Unique dataset leaf: use its raw value (fixes PDF.js's raw Date
            // string rendering and keeps own-writer datasets authoritative).
            initial = raw;
          }
        }
        xfaState.set(key, initial);
        if (!xfaInitialState.has(key)) xfaInitialState.set(key, initial);
      }
      const value = xfaState.get(key);
      if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
        el.checked = Boolean(value);
      } else if (el.tagName === 'SELECT') {
        const str = value === undefined || value === null ? '' : String(value);
        el.value = str;
        if (el.value !== str) {
          const option = Array.from(el.options).find((o) => o.textContent === str || o.value === str);
          if (option) el.value = option.value;
        }
      } else {
        const str = value === undefined || value === null ? '' : String(value);
        if (el.value !== str) el.value = str;
      }
    }
  }

  function syncXfaStateFromDom() {
    if (xfaKind !== 'dynamic' || !root) return;
    const metaList = xfaControlsByPage.get(currentPage);
    if (!Array.isArray(metaList)) return;
    const layerEl = root.querySelector('.xfaLayer');
    if (!layerEl) return;
    const els = layerEl.querySelectorAll('input, textarea, select');
    if (els.length !== metaList.length) return;
    for (let i = 0; i < metaList.length; i += 1) {
      const meta = metaList[i];
      const el = els[i];
      if (!meta || !el || !meta.fieldName) continue;
      const key = xfaControlKey(meta);
      if (meta.tag === 'input' && (meta.type === 'checkbox' || meta.type === 'radio')) {
        xfaState.set(key, Boolean(el.checked));
      } else {
        xfaState.set(key, el.value);
      }
    }
  }

  /**
   * Builds the expected datasets leaf values and annotationStorage entries for
   * fields changed since their initial rendered value. `expected` is used after
   * PDF.js saveDocument() to verify the saved datasets actually contain every
   * edited value; `unmapped` names a changed field that has no unique dataset
   * leaf and therefore cannot be verified/persisted safely.
   */
  function buildXfaSavePlan() {
    const datasetValues = (extracted.xfa && extracted.xfa.datasetValues) || Object.create(null);
    const originalXml = (extracted.xfa && extracted.xfa.datasetsXml) || '';
    const expected = Object.create(null);
    const updates = Object.create(null);
    const storage = [];
    const allMeta = [];
    for (const list of xfaControlsByPage.values()) allMeta.push(...list);
    const seenKeys = new Set();
    const occurrenceByField = new Map();
    let unmapped = null;
    for (const meta of allMeta) {
      const fieldName = meta.fieldName;
      if (!fieldName) continue;
      const key = xfaControlKey(meta);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      // Occurrence index among controls sharing this field name (document
      // order); duplicate-name controls (e.g. several DOBYear fields) map to
      // the same occurrence index among the datasets <data> leaf nodes.
      const occurrence = occurrenceByField.get(fieldName) || 0;
      occurrenceByField.set(fieldName, occurrence + 1);
      if (!xfaState.has(key) || !xfaInitialState.has(key)) continue;
      const current = xfaState.get(key);
      const initial = xfaInitialState.get(key);
      const isBool = meta.tag === 'input' && (meta.type === 'checkbox' || meta.type === 'radio');
      const changed = isBool
        ? Boolean(current) !== Boolean(initial)
        : String(current === undefined || current === null ? '' : current) !==
          String(initial === undefined || initial === null ? '' : initial);
      if (!changed) continue;
      const leafCount = xfaDataLeafCount(originalXml, fieldName);
      if (leafCount < 1 || occurrence >= leafCount || Object.prototype.hasOwnProperty.call(updates, fieldName)) {
        if (!unmapped) unmapped = fieldName;
        continue;
      }
      if (isBool) {
        const original = String(datasetValues[fieldName] ?? '').trim();
        let on = meta.xfaOn || 'on';
        let off = meta.xfaOff || 'off';
        if (original === '1' || original === '0') {
          on = '1';
          off = '0';
        } else if (/^(true|false)$/i.test(original)) {
          on = 'true';
          off = 'false';
        }
        const checked = Boolean(current);
        const value = checked ? on : off;
        expected[fieldName] = value;
        updates[fieldName] = { value, occurrence };
        if (meta.dataId) {
          storage.push({ dataId: meta.dataId, value: checked ? meta.xfaOn || 'on' : meta.xfaOff || 'off' });
        }
      } else {
        const value = current === undefined || current === null ? '' : String(current);
        expected[fieldName] = value;
        updates[fieldName] = { value, occurrence };
        if (meta.dataId) storage.push({ dataId: meta.dataId, value });
      }
    }
    return { expected, updates, storage, unmapped };
  }

  /**
   * For encrypted pure-XFA forms (where byte-level pdf-lib extraction cannot
   * decrypt the datasets), mirror changed text/textarea/select controls into
   * PDF.js annotationStorage and return their values for post-save
   * verification. PDF.js's native XFA serializer then writes the datasets and
   * keeps the original Standard encryption. Checkbox/radio values are already
   * written by XfaLayer's own storage listeners.
   */
  function mirrorChangedXfaStorageValues() {
    const expectedValues = [];
    const allMeta = [];
    for (const list of xfaControlsByPage.values()) allMeta.push(...list);
    const seen = new Set();
    for (const meta of allMeta) {
      if (!meta || !meta.fieldName || !meta.dataId) continue;
      const isBool = meta.tag === 'input' && (meta.type === 'checkbox' || meta.type === 'radio');
      if (isBool) continue;
      const key = xfaControlKey(meta);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!xfaState.has(key) || !xfaInitialState.has(key)) continue;
      const current = xfaState.get(key);
      const initial = xfaInitialState.get(key);
      const value = current === undefined || current === null ? '' : String(current);
      const initialValue = initial === undefined || initial === null ? '' : String(initial);
      if (value === initialValue) continue;
      try {
        annotationStorage.setValue(meta.dataId, { value });
      } catch {
        /* post-save verification reports a failure if this edit did not persist */
      }
      if (!expectedValues.includes(value)) expectedValues.push(value);
    }
    return expectedValues;
  }

  /**
   * PDF.js 4.10.38 lays out XFA exclusive-group radio children on top of each
   * other (all wrappers at the same absolute position). Spread overlapping
   * radio wrappers into a simple left-to-right row (wrapping as needed) so
   * every radio is visible and clickable.
   */
  function fixOverlappingXfaRadios(layerEl) {
    if (!layerEl) return;
    const groups = new Map();
    for (const radio of layerEl.querySelectorAll('input[type="radio"]')) {
      const groupName = radio.getAttribute('name') || '';
      if (!groupName) continue;
      if (!groups.has(groupName)) groups.set(groupName, []);
      groups.get(groupName).push(radio);
    }
    for (const radios of groups.values()) {
      if (radios.length < 2) continue;
      const items = radios.map((radio) => ({
        wrap: radio.closest('.xfaWrapper') || radio.closest('.xfaField') || radio,
      }));
      const rects = items.map((item) => item.wrap.getBoundingClientRect());
      let overlaps = false;
      for (let i = 1; i < rects.length; i += 1) {
        const a = rects[0];
        const b = rects[i];
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) continue;
      const container = radios[0].closest('.xfaExclgroup') || radios[0].closest('.xfaSubform') || layerEl;
      const containerRect = container.getBoundingClientRect();
      const startX = rects[0].left - containerRect.left;
      const startY = rects[0].top - containerRect.top;
      const availableWidth = Math.max(rects[0].width * 2, container.clientWidth || containerRect.width || rects[0].width * radios.length);
      let x = startX;
      let y = startY;
      let rowHeight = 0;
      for (const item of items) {
        const style = window.getComputedStyle(item.wrap);
        const w = item.wrap.offsetWidth || item.wrap.getBoundingClientRect().width;
        const h = item.wrap.offsetHeight || item.wrap.getBoundingClientRect().height;
        if (x > startX && x + w > startX + availableWidth + 1) {
          x = startX;
          y += rowHeight || h;
          rowHeight = 0;
        }
        if (style.position === 'absolute') {
          item.wrap.style.left = `${x}px`;
          item.wrap.style.top = `${y}px`;
        }
        x += w;
        rowHeight = Math.max(rowHeight, h);
      }
    }
  }

  function captureFocusedField(schedule = true) {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!active) return null;
    const infoEntry = elementInfo.get(active);
    if (!infoEntry) return null;
    const field = infoEntry.field;
    const raw = field.type === 'text' ? active.value : readDomRaw(field);
    if (!valuesEqual(raw, field.raw)) {
      field.raw = cloneRaw(raw);
      field.display = displayForRaw(field, field.raw);
      field.pendingInput = true;
      field.touched = true;
      field.revision += 1;
      editRevision += 1;
      dirty = true;
    }
    if (field.pendingInput) {
      writeStorage(field, field.raw);
      if (schedule) scheduleCommit(field);
    }
    return field;
  }

  function scheduleCommit(field) {
    if (destroyed || field.commitScheduled) return;
    field.commitScheduled = true;
    field.commitTimer = setTimeout(() => {
      field.commitScheduled = false;
      field.commitTimer = null;
      if (destroyed) return;
      commitField(field);
    }, 0);
  }

  function cancelScheduledCommits() {
    for (const field of fieldList) {
      if (field.commitScheduled) {
        clearTimeout(field.commitTimer);
        field.commitTimer = null;
        field.commitScheduled = false;
      }
    }
  }

  async function commitField(field) {
    if (destroyed) return;
    const token = (field.commitToken += 1);
    const startRevision = field.revision;
    const batch = newBatch();
    batch.sourceField = field.name;
    const isStale = () => destroyed || token !== field.commitToken || field.revision !== startRevision;
    const task = (async () => {
      const rawCandidate = cloneRaw(field.raw);
      const outcome = await evaluateCandidate(field, rawCandidate, batch);
      if (isStale()) return;

      if (!outcome.ok) {
        rejectField(field, rawCandidate, outcome.message);
        applyFieldsToCurrentDom([field, ...batch.assigned]);
        emitBatch(batch);
        return;
      }

      acceptField(field, outcome.value);
      const calcResult = await recalculateAll(batch, isStale);
      if (isStale()) return;
      for (const cf of calcResult.changed) {
        cf.error = null;
        cf.raw = cloneRaw(cf.accepted);
        cf.pendingInput = false;
        cf.touched = true;
        writeStorage(cf, cf.accepted);
        if (!cf.actions.format) cf.display = displayForRaw(cf, cf.accepted);
      }
      const assignedWithFormat = [...batch.assigned].filter((f) => f.actions.format && !f.error);
      const toFormat = dedupeFields([field, ...calcResult.changed, ...assignedWithFormat]).filter(
        (f) => f && !f.error,
      );
      for (const f of toFormat) await formatField(f, batch);
      if (isStale()) return;
      applyFieldsToCurrentDom(fieldList);
      emitBatch(batch);
    })()
      .catch((error) => {
        if (!destroyed) console.error('PDF field validation failed unexpectedly.', error);
      })
      .finally(() => {
        pendingCommits.delete(task);
        if (field.commitPromise === task) field.commitPromise = null;
      });
    pendingCommits.add(task);
    field.commitPromise = task;
    return task;
  }

  async function waitForPendingCommits() {
    for (let guard = 0; guard < 20 && pendingCommits.size > 0; guard += 1) {
      await Promise.allSettled(Array.from(pendingCommits));
    }
  }

  function handleXfaEdit(el, type) {
    if (destroyed || !el) return;
    const tag = el.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return;
    if (type === 'input' && tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) return;
    syncXfaStateFromDom();
    editRevision += 1;
    dirty = true;
    lastMessages = [];
    lastMessagesSource = null;
    emitChange();
  }

  function onWidgetInput(event) {
    if (destroyed) return;
    const el = event.target;
    if (el && typeof el.closest === 'function' && el.closest('.xfaLayer')) {
      handleXfaEdit(el, 'input');
      return;
    }
    const entry = elementInfo.get(el);
    if (!entry) return;
    const { field } = entry;
    if (field.type === 'checkbox' || field.type === 'radio') return; // handled on change
    let raw;
    if (field.type === 'text') raw = el.value;
    else if (field.type === 'dropdown') raw = el.value === ' ' ? '' : el.value;
    else if (field.type === 'list') {
      raw = Array.from(el.selectedOptions)
        .map((o) => o.value)
        .filter((v) => v !== ' ');
    } else return;
    if (valuesEqual(raw, field.raw) && field.pendingInput) return;
    if (!valuesEqual(raw, field.accepted)) {
      field.raw = cloneRaw(raw);
      field.display = displayForRaw(field, raw);
      field.pendingInput = true;
      field.touched = true;
      field.revision += 1;
      editRevision += 1;
      dirty = true;
      clearOwnMessages(field);
      emitChange();
    }
  }

  function onWidgetChange(event) {
    if (destroyed) return;
    const el = event.target;
    if (el && typeof el.closest === 'function' && el.closest('.xfaLayer')) {
      handleXfaEdit(el, 'change');
      return;
    }
    const entry = elementInfo.get(el);
    if (!entry) return;
    const { field } = entry;
    let raw;
    if (field.type === 'text') {
      raw = field.raw;
      // PDF.js's blur handler may restore stale appearance text; keep our value visible.
      if (el.value !== String(field.raw ?? '') && document.activeElement !== el) {
        el.value = String(field.display ?? field.raw ?? '');
      }
    } else {
      raw = readDomRaw(field);
    }
    if (!valuesEqual(raw, field.raw)) {
      field.raw = cloneRaw(raw);
      field.display = displayForRaw(field, raw);
      field.pendingInput = true;
      field.touched = true;
      field.revision += 1;
      editRevision += 1;
      dirty = true;
      clearOwnMessages(field);
      emitChange();
    }
    scheduleCommit(field);
  }

  function onWidgetFocusOut(event) {
    if (destroyed) return;
    const el = event.target;
    const entry = elementInfo.get(el);
    if (!entry) return;
    const { field } = entry;
    if (field.type !== 'text') return;
    const show = field.error ? String(field.raw ?? '') : String(field.display ?? field.raw ?? '');
    // Restore after PDF.js's own blur handler (which can put stale appearance text back).
    if (el.value !== show) el.value = show;
    if (field.pendingInput) scheduleCommit(field);
  }

  host.addEventListener('input', onWidgetInput);
  host.addEventListener('change', onWidgetChange);
  host.addEventListener('focusout', onWidgetFocusOut);

  /* ---------- Links (internal navigation only; no script/external schemes) ---------- */

  async function resolveDestination(destination) {
    try {
      let explicit = destination;
      if (typeof destination === 'string') explicit = await pdfDoc.getDestination(destination);
      if (!Array.isArray(explicit) || explicit.length === 0) return null;
      const first = explicit[0];
      let pageIndex = null;
      if (Number.isInteger(first)) pageIndex = first;
      else if (first && typeof first === 'object') pageIndex = await pdfDoc.getPageIndex(first);
      if (Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < pageCount) return pageIndex + 1;
    } catch {
      /* unresolvable destination */
    }
    return null;
  }

  const linkService = {
    addLinkAttributes(link, url) {
      const parsed = createValidAbsoluteUrl(url, document.baseURI, { addDefaultProtocol: false });
      if (parsed && SAFE_LINK_PROTOCOLS.has(parsed.protocol)) {
        link.href = parsed.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';
      } else {
        link.href = '#';
        link.addEventListener('click', (event) => event.preventDefault());
      }
    },
    getDestinationHash() {
      return '#';
    },
    getAnchorUrl() {
      return '#';
    },
    goToDestination(destination) {
      resolveDestination(destination).then((pageNumber) => {
        if (pageNumber === null || destroyed) return;
        goToPage(pageNumber).catch(() => {});
      });
    },
    executeNamedAction() {},
    executeSetOCGState() {},
  };

  /* ---------- Rendering (single current page) ---------- */

  function cancelActiveTasks() {
    for (const task of Array.from(activeRenderTasks)) {
      try {
        task.cancel();
      } catch {
        /* task may already have settled */
      }
    }
    activeRenderTasks.clear();
  }

  function releaseNode(node) {
    if (!node || typeof node.querySelectorAll !== 'function') return;
    for (const canvas of node.querySelectorAll('canvas')) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  function findScroller(el) {
    let node = el;
    while (node && node !== document.body && node !== document.documentElement) {
      try {
        const style = window.getComputedStyle(node);
        if (/(auto|scroll|overlay)/.test(style.overflowY) || /(auto|scroll|overlay)/.test(style.overflowX)) return node;
      } catch {
        /* ignore */
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement || null;
  }

  function isValidPageNumber(value) {
    return Number.isInteger(value) && value >= 1 && value <= pageCount;
  }

  function invalidPageError(value) {
    if (typeof value === 'number' && Number.isInteger(value)) {
      return new Error(`Page ${value} is out of range. Enter a page number from 1 to ${pageCount}.`);
    }
    return new Error(`Invalid page number. Enter a whole number from 1 to ${pageCount}.`);
  }

  function pageError(pageNumber, error) {
    const detail = errorMessage(error) || 'the page could not be drawn';
    return new Error(`Could not render page ${pageNumber}: ${detail}`);
  }

  function attachRenderedPage({ pageEl, newEls, targetPage, scale, samePage, scroller, ratioY, ratioX, oldRoot, batch }) {
    host.replaceChildren(pageEl);
    root = pageEl;
    widgetEls = newEls;
    rebuildElementInfo(newEls);
    if (oldRoot && oldRoot !== pageEl) releaseNode(oldRoot);

    currentPage = targetPage;
    lastScale = scale;
    renderedOnce = true;

    if (scroller) {
      if (samePage) {
        const maxY = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const maxX = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        scroller.scrollTop = Math.round(ratioY * maxY);
        scroller.scrollLeft = Math.round(ratioX * maxX);
      } else {
        scroller.scrollTop = 0;
        scroller.scrollLeft = 0;
      }
    }

    if (batchHasNotice(batch)) {
      emitBatch(batch);
    } else {
      applyBatchWarnings(batch);
    }
  }

  async function renderInternal(scale, targetPage) {
    const generation = (renderGeneration += 1);
    cancelActiveTasks();

    // Commit a pending focused edit into field state/storage before replacing DOM.
    captureFocusedField(true);
    if (xfaKind === 'dynamic') syncXfaStateFromDom();

    const samePage = renderedOnce && targetPage === currentPage;
    const scroller = findScroller(host);
    let ratioY = 0;
    let ratioX = 0;
    if (samePage && scroller) {
      const maxY = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      const maxX = Math.max(1, scroller.scrollWidth - scroller.clientWidth);
      ratioY = scroller.scrollTop / maxY;
      ratioX = scroller.scrollLeft / maxX;
    }

    const oldRoot = root;
    if (oldRoot) oldRoot.style.pointerEvents = 'none';
    let pageEl = null;
    const stale = () => destroyed || generation !== renderGeneration;
    const batch = newBatch();

    try {
      if (xfaKind === 'dynamic') {
        const xfaPage = xfaPages.get(targetPage);
        if (!xfaPage) {
          throw pageError(targetPage, new Error(`the XFA page is unavailable. ${XFA_RENDER_ERROR}`));
        }
        let xfaViewport;
        try {
          xfaViewport = getXfaPageViewport(xfaPage, { scale }).clone({ dontFlip: true });
        } catch (error) {
          throw pageError(
            targetPage,
            new Error(`the XFA page size could not be scaled (${errorMessage(error) || 'invalid page size'}). ${XFA_RENDER_ERROR}`),
          );
        }
        const cssWidth = Math.max(1, Math.floor(xfaViewport.width));
        const cssHeight = Math.max(1, Math.floor(xfaViewport.height));

        pageEl = document.createElement('div');
        pageEl.className = 'pdf-page';
        pageEl.dataset.pageNumber = String(targetPage);
        pageEl.style.position = 'relative';
        pageEl.style.width = `${cssWidth}px`;
        pageEl.style.height = `${cssHeight}px`;
        pageEl.style.margin = '0 auto';
        pageEl.style.flex = '0 0 auto';
        pageEl.style.setProperty('--scale-factor', String(scale));

        // Blank white canvas keeps the single-page surface/testids consistent
        // for UI metrics; the XFA layer below carries the visible form.
        const canvas = document.createElement('canvas');
        canvas.className = 'pdf-page-canvas';
        canvas.dataset.testid = 'pdf-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
        const canvasWidth = Math.max(1, Math.floor(xfaViewport.width * pixelRatio));
        const canvasHeight = Math.max(1, Math.floor(xfaViewport.height * pixelRatio));
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvasWidth, canvasHeight);
        }
        pageEl.append(canvas);

        const layerDiv = document.createElement('div');
        layerDiv.dataset.testid = 'annotation-layer';
        pageEl.append(layerDiv);
        try {
          XfaLayer.render({
            xfaHtml: xfaPage,
            viewport: xfaViewport,
            div: layerDiv,
            annotationStorage,
            linkService,
            intent: 'display',
          });
        } catch (error) {
          if (stale()) return;
          throw pageError(
            targetPage,
            new Error(`the XFA form could not be rendered (${errorMessage(error) || 'XFA rendering error'}). ${XFA_RENDER_ERROR}`),
          );
        }
        if (stale()) return;
        if (!layerDiv.firstChild) {
          throw pageError(targetPage, new Error(`the XFA form produced no visible content. ${XFA_RENDER_ERROR}`));
        }
        applyXfaStateToLayer(layerDiv, xfaControlsByPage.get(targetPage) || []);
        decorateXfaLayer(layerDiv);
        attachRenderedPage({
          pageEl,
          newEls: new Map(),
          targetPage,
          scale,
          samePage,
          scroller,
          ratioY,
          ratioX,
          oldRoot,
          batch,
        });
        fixOverlappingXfaRadios(layerDiv);
        return;
      }

      const stored = pageAnnotations.get(targetPage);
      if (!stored) throw pageError(targetPage, new Error('the page was not found'));
      if (stored.error) throw pageError(targetPage, stored.error);
      const annotations = stored.annotations;

      let page;
      let viewport;
      try {
        page = await getPageProxy(targetPage);
        viewport = page.getViewport({ scale });
      } catch (error) {
        if (stale()) return;
        throw pageError(targetPage, error);
      }
      if (stale()) return;

      const cssWidth = Math.max(1, Math.floor(viewport.width));
      const cssHeight = Math.max(1, Math.floor(viewport.height));

      pageEl = document.createElement('div');
      pageEl.className = 'pdf-page';
      pageEl.dataset.pageNumber = String(targetPage);
      pageEl.style.position = 'relative';
      pageEl.style.width = `${cssWidth}px`;
      pageEl.style.height = `${cssHeight}px`;
      pageEl.style.margin = '0 auto';
      pageEl.style.flex = '0 0 auto';
      pageEl.style.setProperty('--scale-factor', String(scale));

      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-page-canvas';
      canvas.dataset.testid = 'pdf-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
      const canvasWidth = Math.max(1, Math.floor(viewport.width * pixelRatio));
      const canvasHeight = Math.max(1, Math.floor(viewport.height * pixelRatio));
      const scaleX = canvasWidth / cssWidth;
      const scaleY = canvasHeight / cssHeight;
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      pageEl.append(canvas);

      const layerDiv = document.createElement('div');
      layerDiv.className = 'annotationLayer';
      layerDiv.dataset.testid = 'annotation-layer';
      pageEl.append(layerDiv);

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw pageError(targetPage, new Error('the canvas context is unavailable'));
      const task = page.render({
        canvasContext: ctx,
        viewport,
        transform: scaleX !== 1 || scaleY !== 1 ? [scaleX, 0, 0, scaleY, 0, 0] : null,
        annotationMode: AnnotationMode.ENABLE_FORMS,
        background: '#ffffff',
      });
      activeRenderTasks.add(task);
      try {
        await task.promise;
      } catch (error) {
        if (stale() || (error && error.name === 'RenderingCancelledException')) return;
        throw pageError(targetPage, error);
      } finally {
        activeRenderTasks.delete(task);
      }
      if (stale()) return;

      if (annotations.length > 0) {
        try {
          const layer = new AnnotationLayer({ div: layerDiv, page, viewport });
          await layer.render({
            viewport,
            div: layerDiv,
            annotations,
            page,
            linkService,
            annotationStorage,
            imageResourcesPath: '',
            renderForms: true,
            enableScripting: false,
            hasJSActions: false,
          });
        } catch (error) {
          if (stale()) return;
          throw pageError(targetPage, error);
        }
      } else {
        layerDiv.style.width = `${cssWidth}px`;
        layerDiv.style.height = `${cssHeight}px`;
      }
      if (stale()) return;

      const newEls = collectElements(layerDiv);

      // Initial format pass for fields on this page that have a format action.
      const pageFields = fieldList.filter((f) => f.widgets.some((w) => w.page === targetPage));
      for (const field of pageFields) {
        if (field.actions.format && !field.displayComputed && !field.error) {
          await formatField(field, batch);
          if (stale()) return;
        }
      }

      // Accessible names, restored values and invalid markers before the DOM is attached.
      applyFieldsToDomWith(fieldList, newEls);

      attachRenderedPage({
        pageEl,
        newEls,
        targetPage,
        scale,
        samePage,
        scroller,
        ratioY,
        ratioX,
        oldRoot,
        batch,
      });
    } catch (error) {
      if (stale()) return;
      if (oldRoot && root === oldRoot) oldRoot.style.pointerEvents = '';
      releaseNode(pageEl);
      if (error instanceof Error && /^Could not render page \d+/.test(error.message)) throw error;
      throw new Error(`Could not render the document: ${errorMessage(error) || 'unknown rendering error'}`);
    }
  }

  async function render(scaleInput, pageNumber) {
    if (destroyed) {
      throw new Error('This document has been closed. Open a PDF to continue.');
    }
    const scale =
      typeof scaleInput === 'string' && scaleInput.trim() !== '' ? Number(scaleInput) : scaleInput;
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
      throw new Error('Zoom scale must be a positive number.');
    }
    let targetPage = currentPage;
    if (pageNumber !== undefined && pageNumber !== null) {
      if (!isValidPageNumber(pageNumber)) throw invalidPageError(pageNumber);
      targetPage = pageNumber;
    }
    await renderInternal(scale, targetPage);
  }

  async function goToPage(pageNumber) {
    if (destroyed) {
      throw new Error('This document has been closed. Open a PDF to continue.');
    }
    if (!isValidPageNumber(pageNumber)) throw invalidPageError(pageNumber);
    const scale = lastScale === null ? 1 : lastScale;
    await renderInternal(scale, pageNumber);
    return currentPage;
  }

  /* ---------- Save (validate everything, then serialize) ---------- */

  function buildSaveError(issues) {
    const details = issues.map((i) => `${i.field}: ${i.message}`).join('; ');
    const err = new Error(
      `Cannot save yet. Fix ${issues.length === 1 ? 'this field' : `these ${issues.length} fields`}: ${details}`,
    );
    err.issues = issues;
    return err;
  }

  async function save() {
    if (destroyed) {
      throw new Error('This document has been closed. Open a PDF to continue.');
    }
    if (!xfaStatus.canSave) {
      throw new Error(xfaStatus.saveDisabledReason || 'Saving is disabled for this document.');
    }

    cancelScheduledCommits();
    captureFocusedField(false);
    if (xfaKind === 'dynamic') syncXfaStateFromDom();
    await waitForPendingCommits();
    if (destroyed) {
      throw new Error('This document has been closed. Open a PDF to continue.');
    }
    cancelScheduledCommits();

    const batch = newBatch();
    batch.sourceField = null; // document-wide validation pass
    const rev = editRevision;
    const staleSave = () => editRevision !== rev;

    try {
      // 1. Validate every field (keystroke, required, validate, blur handlers).
      for (const field of fieldList) {
        if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');
        if (field.type === 'button' || field.type === 'signature' || field.type === 'unknown') continue;
        const rawCandidate = cloneRaw(field.raw);
        const hasRules = Boolean(field.required || field.actions.keystroke || field.actions.validate || field.actions.blur);
        if (!hasRules) {
          // No declared rules: accept the pending value as-is (plain field).
          if (!valuesEqual(field.accepted, rawCandidate) || field.touched || field.pendingInput) {
            acceptField(field, rawCandidate);
          }
          if (!field.actions.format && field.display !== displayForRaw(field, field.accepted)) {
            field.display = displayForRaw(field, field.accepted);
          }
          continue;
        }
        const outcome = await evaluateCandidate(field, rawCandidate, batch);
        if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');
        if (!outcome.ok) {
          rejectField(field, rawCandidate, outcome.message);
        } else {
          acceptField(field, outcome.value);
        }
      }

      // 2. Recalculate dependent fields in /CO order.
      const calcResult = await recalculateAll(batch, staleSave);
      if (calcResult.stale || staleSave()) {
        throw new Error('The document changed while it was being checked. Try Save again.');
      }
      for (const cf of calcResult.changed) {
        cf.error = null;
        cf.raw = cloneRaw(cf.accepted);
        cf.pendingInput = false;
        cf.touched = true;
        writeStorage(cf, cf.accepted);
        if (!cf.actions.format) cf.display = displayForRaw(cf, cf.accepted);
      }

      // 3. Validate recalculated fields whose value changed and that declare rules.
      for (const cf of calcResult.changed) {
        const hasRules = Boolean(cf.actions.validate || cf.actions.blur || cf.actions.keystroke || cf.required);
        if (!hasRules) {
          cf.error = null;
          continue;
        }
        const rawCandidate = cloneRaw(cf.accepted);
        const outcome = await evaluateCandidate(cf, rawCandidate, batch);
        if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');
        if (!outcome.ok) rejectField(cf, rawCandidate, outcome.message);
        else {
          cf.error = null;
          const finalVal = outcome.value;
          if (!valuesEqual(finalVal, cf.accepted)) {
            cf.accepted = cloneRaw(finalVal);
            cf.raw = cloneRaw(finalVal);
            writeStorage(cf, cf.accepted);
          }
        }
      }

      // 4. Format displays for all fields with format actions that are valid.
      for (const field of fieldList) {
        if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');
        if (field.error) {
          // Keep the last accepted display for storage/serialization; the DOM shows field.raw.
          continue;
        }
        if (field.actions.format) {
          await formatField(field, batch);
        } else {
          field.display = displayForRaw(field, field.accepted);
          field.displayComputed = true;
        }
      }
      if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');

      applyFieldsToCurrentDom(fieldList);

      const issues = errorsList();
      if (issues.length > 0) {
        emitBatch(batch);
        throw buildSaveError(issues);
      }

      if (xfaKind === 'dynamic') {
        if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');
        syncXfaStateFromDom();
        if (encrypted) {
          // Encrypted pure XFA: rely on PDF.js's own XFA serializer, which
          // writes the datasets packet and preserves the Standard encryption
          // of the original document. Verify the saved bytes by reopening
          // them with PDF.js before handing the copy to the browser.
          const expectedValues = mirrorChangedXfaStorageValues();
          let result;
          try {
            result =
              annotationStorage.size > 0 ? await pdfDoc.saveDocument() : await pdfDoc.getData();
          } catch (error) {
            const detail = errorMessage(error) || 'unknown error';
            throw new Error(`Could not save the edited PDF: ${detail}. Your edits are still here.`);
          }
          if (staleSave()) {
            throw new Error('The document changed while it was being checked. Try Save again.');
          }
          const output = toUint8Array(result);
          if (!output || output.byteLength === 0) {
            throw new Error(
              'Could not save the edited PDF: the PDF engine produced an empty file. Your edits are still here.',
            );
          }
          if (annotationStorage.size > 0) {
            const verification = await verifyEncryptedXfaSavedPdf(output, expectedValues, pageCount);
            if (!verification.ok) {
              if (!destroyed) emitChange();
              throw new Error(
                `Could not save the edited PDF: the saved XFA data could not be verified (${verification.reason || 'verification failed'}). Your edits are still here.`,
              );
            }
          }
          if (staleSave()) {
            throw new Error('The document changed while it was being checked. Try Save again.');
          }
          dirty = false;
          emitBatch(batch);
          return output;
        }
        const xfaPlan = buildXfaSavePlan();
        if (xfaPlan.unmapped) {
          throw new Error(
            `Could not save the edited PDF: changes to field "${xfaPlan.unmapped}" cannot be mapped to a unique XFA datasets entry, so they cannot be persisted safely. Your edits are still here.`,
          );
        }
        const hasEdits = Object.keys(xfaPlan.expected).length > 0;
        let savedBytes = null;
        if (!hasEdits) {
          savedBytes = pdfDataBytes.slice();
        } else {
          try {
            savedBytes = await updateXfaDatasetsPdf(pdfDataBytes, xfaPlan.updates);
          } catch (error) {
            const detail = errorMessage(error) || 'unknown error';
            throw new Error(`Could not save the edited PDF: ${detail}. Your edits are still here.`);
          }
          if (!savedBytes || savedBytes.byteLength === 0) {
            throw new Error(
              'Could not save the edited PDF: the XFA datasets could not be written safely. Your edits are still here.',
            );
          }
          const verification = await verifyXfaSavedPdf(
            savedBytes,
            extracted.xfa && extracted.xfa.datasetsXml,
            xfaPlan.expected,
          );
          if (!verification.ok) {
            if (!destroyed) emitChange();
            throw new Error(
              `Could not save the edited PDF: the saved XFA data could not be verified (${verification.reason || 'verification failed'}). Your edits are still here.`,
            );
          }
        }
        if (staleSave()) throw new Error('The document changed while it was being checked. Try Save again.');
        dirty = false;
        emitBatch(batch);
        return toUint8Array(savedBytes);
      }

      // Ensure a pending accepted edit is in annotationStorage before serializing.
      for (const field of fieldList) {
        if (field.touched && !valuesEqual(field.accepted, field.initialAccepted)) {
          writeStorage(field, field.accepted);
        }
      }

      let result;
      try {
        result = annotationStorage.size > 0 ? await pdfDoc.saveDocument() : await pdfDoc.getData();
      } catch (error) {
        const detail = errorMessage(error) || 'unknown error';
        throw new Error(`Could not save the edited PDF: ${detail}. Your edits are still here.`);
      }
      if (staleSave()) {
        throw new Error('The document changed while it was being checked. Try Save again.');
      }
      const output = toUint8Array(result);
      if (!output || output.byteLength === 0) {
        throw new Error('Could not save the edited PDF: the PDF engine produced an empty file. Your edits are still here.');
      }

      dirty = false;
      emitBatch(batch);
      return output;
    } catch (error) {
      if (error && Array.isArray(error.issues)) throw error;
      if (error instanceof Error && /^Could not save the edited PDF:/.test(error.message)) throw error;
      if (error instanceof Error && /changed while it was being checked|has been closed/.test(error.message)) throw error;
      throw new Error(`Could not save the edited PDF: ${errorMessage(error) || 'unknown error'}. Your edits are still here.`);
    }
  }

  /**
   * Builds a flattened static PDF of every page with the current filled values.
   * - AcroForm / hybrid pages are rasterised by PDF.js with
   *   annotationMode=ENABLE_STORAGE + intent=print, which draws the current
   *   field appearances into the page canvas.
   * - Pure dynamic XFA pages are rendered with XfaLayer (print intent, current
   *   annotationStorage values) and rasterised with html2canvas.
   * Each page image is embedded into a fresh pdf-lib document with the original
   * page size, so the result has no form fields and prints identically for any
   * PDF type (including encrypted XFA forms). Does not modify source bytes or
   * the dirty state.
   */
  async function buildStaticPrintPdf() {
    if (destroyed) throw new Error('This document has been closed. Open a PDF to print it.');
    captureFocusedField(true);
    await waitForPendingCommits();
    if (destroyed) throw new Error('This document has been closed. Open a PDF to print it.');
    if (xfaKind === 'dynamic') {
      syncXfaStateFromDom();
      mirrorChangedXfaStorageValues();
    }
    const staticDoc = await PDFDocument.create();

    for (let n = 1; n <= pageCount; n += 1) {
      if (destroyed) throw new Error('This document has been closed. Open a PDF to print it.');

      if (xfaKind === 'dynamic') {
        const xfaPage = xfaPages.get(n);
        if (!xfaPage) throw new Error(`Could not prepare page ${n} for printing: XFA layout is unavailable.`);
        let viewport;
        try {
          viewport = getXfaPageViewport(xfaPage, { scale: 1 }).clone({ dontFlip: true });
        } catch (error) {
          throw new Error(`Could not prepare page ${n} for printing. ${errorMessage(error) || 'invalid XFA page size'}`);
        }
        const width = Math.max(1, Math.ceil(viewport.width));
        const height = Math.max(1, Math.ceil(viewport.height));
        const host = document.createElement('div');
        host.setAttribute('aria-hidden', 'true');
        // Keep the capture host at a normal viewport origin behind the app
        // (z-index below the root) so html2canvas measures native XFA controls
        // correctly; a far-offscreen fixed element clipped textarea/select text.
        host.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;background:#ffffff;overflow:hidden;z-index:-2147483647;pointer-events:none;`;
        const layer = document.createElement('div');
        layer.style.cssText = 'position:absolute;inset:0;';
        host.append(layer);
        document.body.append(host);
        try {
          // Use the regular display renderer offscreen: it applies the current
          // annotationStorage values to every native control exactly as the
          // on-screen form shows them, which html2canvas then rasterises.
          // (intent:'print' clips/mis-renders some XFA textarea/choice values
          // under html2canvas.)
          XfaLayer.render({
            xfaHtml: xfaPage,
            viewport,
            div: layer,
            annotationStorage,
            linkService,
            intent: 'display',
          });
          try {
            await document.fonts?.ready;
          } catch {
            /* optional */
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          overlayXfaTextControlsForCapture(layer);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const canvas = await html2canvas(host, {
            scale: PRINT_RENDER_SCALE,
            backgroundColor: '#ffffff',
            useCORS: false,
            logging: false,
            width,
            height,
            windowWidth: Math.max(window.innerWidth, width + 40),
            windowHeight: Math.max(window.innerHeight, height + 40),
          });
          const jpeg = canvas.toDataURL('image/jpeg', 0.92);
          const image = await staticDoc.embedJpg(jpeg);
          const outPage = staticDoc.addPage([viewport.width, viewport.height]);
          outPage.drawImage(image, { x: 0, y: 0, width: viewport.width, height: viewport.height });
        } catch (error) {
          throw new Error(
            `Could not prepare page ${n} for printing. ${errorMessage(error) || 'XFA rendering failed'}`,
          );
        } finally {
          host.remove();
        }
        continue;
      }

      let page;
      let baseViewport;
      let viewport;
      try {
        page = await getPageProxy(n);
        baseViewport = page.getViewport({ scale: 1 });
        viewport = page.getViewport({ scale: PRINT_RENDER_SCALE });
      } catch (error) {
        throw new Error(`Could not prepare page ${n} for printing. ${errorMessage(error) || 'page unavailable'}`);
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error(`Could not prepare page ${n} for printing. Canvas is unavailable.`);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      try {
        await page.render({
          canvasContext: ctx,
          viewport,
          annotationMode: AnnotationMode.ENABLE_STORAGE,
          annotationStorage,
          intent: 'print',
          background: '#ffffff',
        }).promise;
      } catch (error) {
        throw new Error(`Could not render page ${n} for printing. ${errorMessage(error) || 'page render failed'}`);
      }
      const jpeg = canvas.toDataURL('image/jpeg', 0.92);
      const image = await staticDoc.embedJpg(jpeg);
      const outPage = staticDoc.addPage([baseViewport.width, baseViewport.height]);
      outPage.drawImage(image, { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height });
    }

    if (destroyed) throw new Error('This document has been closed. Open a PDF to print it.');
    return await staticDoc.save({ useObjectStreams: false });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    renderGeneration += 1;
    cancelActiveTasks();
    cancelScheduledCommits();
    host.removeEventListener('input', onWidgetInput);
    host.removeEventListener('change', onWidgetChange);
    host.removeEventListener('focusout', onWidgetFocusOut);
    if (root) {
      releaseNode(root);
      root.remove();
      root = null;
    }
    if (host.firstChild) host.replaceChildren();
    widgetEls = new Map();
    elementInfo = new Map();
    try {
      engine?.dispose();
    } catch {
      /* ignore */
    }
    try {
      annotationStorage.onSetModified = null;
    } catch {
      /* ignore */
    }
    try {
      const pending = pdfDoc.destroy();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* ignore */
    }
  }

  // Run document-level JavaScript once up front (function definitions, top-level alerts).
  if (hasAnyScript && extracted.docScripts && extracted.docScripts.length > 0) {
    try {
      const init = await ensureEngine().initDocument();
      for (const w of init.warnings || []) addGlobalWarning(w);
      for (const m of init.messages || []) {
        if (typeof m === 'string' && pendingInitMessages.length < 200) pendingInitMessages.push(m);
      }
      if (init.initFieldValues) applyInitFieldValues(init.initFieldValues);
      if (init.initFailed) {
        if (init.timeout) {
          addGlobalWarning(
            `Document-level JavaScript exceeded the ${JS_LIMITS.WALL_TIMEOUT_MS} ms wall-clock limit during initialization and the worker was terminated; document functions are unavailable and actions that depend on them are unverified.`,
          );
        } else {
          addGlobalWarning(
            `Document-level JavaScript could not be initialized (${init.initFailed}); document functions are unavailable and actions that depend on them are unverified.`,
          );
        }
      }
    } catch (error) {
      addGlobalWarning(`Document-level JavaScript could not be initialized (${errorMessage(error) || 'worker error'}); document functions are unavailable.`);
    }
  }

  return {
    get pageCount() {
      return pageCount;
    },
    get currentPage() {
      return currentPage;
    },
    render,
    goToPage,
    save,
    buildStaticPrintPdf,
    destroy,
    xfa: xfaStatus,
    get canSave() {
      return xfaStatus.canSave;
    },
    get saveDisabledReason() {
      return xfaStatus.canSave ? null : xfaStatus.saveDisabledReason || null;
    },
    get saveBlockedReason() {
      return xfaStatus.canSave ? null : xfaStatus.saveDisabledReason || 'Saving is disabled for this document.';
    },
  };
}
