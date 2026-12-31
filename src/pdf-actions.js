/* PDFReader - AcroForm action extraction (owner: David).
 *
 * Reads the raw AcroForm dictionaries from the PDF bytes with pdf-lib (already
 * a project dependency) to recover field additional-action scripts (/AA entries
 * K/F/V/C/Bl), the /CO calculation order, and document-level JavaScript
 * (Names/JavaScript tree and OpenAction JavaScript). PDF.js does not expose all
 * of these scripts through its public API.
 *
 * Pure data extraction only: nothing from the PDF is executed here. Callers
 * pass the recovered script text to the bounded worker interpreter.
 */

import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';

const name = (n) => PDFName.of(n);

function resolve(context, obj) {
  return obj instanceof PDFRef ? context.lookup(obj) : obj;
}

function keyOf(ref) {
  return ref instanceof PDFRef ? ref.toString() : null;
}

function textOf(obj) {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    try {
      return obj.decodeText();
    } catch {
      try {
        return obj.asString();
      } catch {
        return '';
      }
    }
  }
  return '';
}

function decodeBytes(bytes) {
  if (!bytes || bytes.length === 0) return '';
  try {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}

function streamText(stream) {
  try {
    let bytes = null;
    if (stream instanceof PDFRawStream) {
      const decoded = decodePDFRawStream(stream);
      bytes = decoded.decode();
    } else if (stream instanceof PDFStream) {
      bytes =
        typeof stream.getUnencodedContents === 'function'
          ? stream.getUnencodedContents()
          : stream.asUint8Array();
    }
    return decodeBytes(bytes);
  } catch {
    return '';
  }
}

/** Returns the JavaScript source of an action dictionary (/S /JavaScript), or null. */
function actionScript(context, actionObj) {
  const dict = resolve(context, actionObj);
  if (!(dict instanceof PDFDict)) return null;
  const subtype = resolve(context, dict.get(name('S')));
  if (!(subtype instanceof PDFName) || subtype.asString() !== '/JavaScript') return null;
  const js = resolve(context, dict.get(name('JS')));
  if (js instanceof PDFString || js instanceof PDFHexString) return textOf(js);
  if (js instanceof PDFRawStream || js instanceof PDFStream) return streamText(js);
  return '';
}

function decodeXmlEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Extracts leaf element values from XFA datasets XML (local names -> text). */
function parseDatasetValues(xml) {
  // Only leaf names that occur exactly once are kept: duplicate local names
  // (for example DOBYear under several different subforms) cannot be mapped
  // safely by name alone; PDF.js's own binding remains authoritative for those.
  const unique = Object.create(null);
  const counts = Object.create(null);
  if (!xml) return unique;
  const re = /<([A-Za-z_][\w:.-]*)(?:\s[^>]*)?>([^<]*)<\/\1\s*>/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const local = match[1].includes(':') ? match[1].slice(match[1].lastIndexOf(':') + 1) : match[1];
    if (!local || local === 'data' || local === 'datasets' || local === 'Signature') continue;
    counts[local] = (counts[local] || 0) + 1;
    unique[local] = decodeXmlEntities(match[2]).trim();
  }
  for (const key of Object.keys(unique)) {
    if (counts[key] !== 1) delete unique[key];
  }
  return unique;
}

/** Ordered list of element names in an XML fragment (attributes/text ignored). */
export function xfaDatasetsSkeleton(xml) {
  const out = [];
  if (!xml) return out;
  const re = /<\/?([A-Za-z_][\w:.-]*)[^>]*>/g;
  let match;
  while ((match = re.exec(xml)) !== null) out.push(match[1]);
  return out;
}

function xfaLeafValues(xml, fieldName) {
  const local = fieldName.includes(':') ? fieldName.slice(fieldName.lastIndexOf(':') + 1) : fieldName;
  const escaped = local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const values = [];
  const paired = new RegExp(`<(?:[\\w.-]+:)?${escaped}(?:\\s[^>]*)?>([^<]*)<\\/(?:[\\w.-]+:)?${escaped}\\s*>`, 'g');
  let match;
  while ((match = paired.exec(xml)) !== null) values.push(decodeXmlEntities(match[1]).trim());
  const selfClosing = new RegExp(`<(?:[\\w.-]+:)?${escaped}(?:\\s[^>]*?)?\\s*\\/>`, 'g');
  while ((match = selfClosing.exec(xml)) !== null) values.push('');
  return values;
}

/**
 * Ordered leaf elements with their decoded text kept EXACTLY (no trim) so
 * trailing/leading whitespace in untouched nodes is preserved and verified.
 */
function xfaLeafEntries(xml) {
  const entries = [];
  if (!xml) return entries;
  const re = /<([A-Za-z_][\w:.-]*)(?:\s[^>]*)?(?:\/>|>([^<]*)<\/\1\s*>)/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    entries.push({ name: xfaLocalName(match[1]), value: decodeXmlEntities(match[2] || '') });
  }
  return entries;
}

/**
 * Checks that a saved candidate's XFA datasets XML has the same element
 * structure as the original, that untouched leaf text (including whitespace)
 * is unchanged, and that every expected field value is present in a leaf
 * with the matching name. Pass { strictUnrelatedLeaves: false } only for the
 * PDF.js binding-compatibility probe, where PDF.js normalizes unrelated text
 * (the shipped scoped writer is always verified strictly).
 */
export function verifyXfaDatasetsXml(candidateXml, originalXml, expectedUpdates, options = {}) {
  if (!candidateXml) return { ok: false, reason: 'the datasets packet is missing' };
  if (originalXml) {
    const before = xfaDatasetsSkeleton(originalXml);
    const after = xfaDatasetsSkeleton(candidateXml);
    if (before.length !== after.length || before.some((tag, index) => tag !== after[index])) {
      return { ok: false, reason: 'the datasets structure changed' };
    }
    if (options.strictUnrelatedLeaves !== false) {
      const edited = new Set(Object.keys(expectedUpdates || {}).map((field) => xfaLocalName(field)));
      const originalLeaves = xfaLeafEntries(originalXml).filter((entry) => !edited.has(entry.name));
      const candidateLeaves = xfaLeafEntries(candidateXml).filter((entry) => !edited.has(entry.name));
      if (originalLeaves.length !== candidateLeaves.length) {
        return { ok: false, reason: 'the datasets content outside the edited fields changed' };
      }
      for (let i = 0; i < originalLeaves.length; i += 1) {
        if (originalLeaves[i].name !== candidateLeaves[i].name || originalLeaves[i].value !== candidateLeaves[i].value) {
          return { ok: false, reason: 'the datasets content outside the edited fields changed' };
        }
      }
    }
  }
  for (const [fieldName, expectedValue] of Object.entries(expectedUpdates || {})) {
    const leaves = xfaLeafValues(candidateXml, fieldName);
    if (leaves.length === 0) return { ok: false, reason: `field "${fieldName}" is missing from the datasets packet` };
    const expected = String(expectedValue === undefined || expectedValue === null ? '' : expectedValue).trim();
    const originalLeaves = originalXml ? xfaLeafValues(originalXml, fieldName) : [];
    if (originalLeaves.length === 0 || leaves.length === 1) {
      if (leaves.length === 1) {
        if (leaves[0] !== expected) return { ok: false, reason: `field "${fieldName}" was not persisted` };
      } else if (!leaves.includes(expected)) {
        return { ok: false, reason: `field "${fieldName}" was not persisted` };
      }
      continue;
    }
    // Duplicate leaf names (for example several DOBYear nodes): the candidate
    // must equal the original multiset with exactly one leaf changed to the
    // expected value.
    const counts = new Map();
    for (const value of originalLeaves) counts.set(value, (counts.get(value) || 0) - 1);
    for (const value of leaves) counts.set(value, (counts.get(value) || 0) + 1);
    const diffs = Array.from(counts.entries()).filter(([, delta]) => delta !== 0);
    const plus = diffs.filter(([, delta]) => delta === 1);
    const minus = diffs.filter(([, delta]) => delta === -1);
    if (diffs.length !== 2 || plus.length !== 1 || minus.length !== 1 || plus[0][0] !== expected) {
      return { ok: false, reason: `field "${fieldName}" was not persisted` };
    }
  }
  return { ok: true };
}

/** Reads and validates the XFA datasets packet of saved PDF bytes. */
export async function verifyXfaSavedPdf(bytes, originalXml, expectedUpdates, options = {}) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: false });
  } catch {
    return { ok: false, reason: 'the saved PDF could not be read back' };
  }
  try {
    const context = doc.context;
    const acro = resolve(context, doc.catalog.get(name('AcroForm')));
    if (!(acro instanceof PDFDict)) return { ok: false, reason: 'the saved PDF has no AcroForm data' };
    const xfa = resolve(context, acro.get(name('XFA')));
    if (!(xfa instanceof PDFArray)) return { ok: false, reason: 'the saved PDF has no XFA packets' };
    let xml = null;
    for (let i = 0; i + 1 < xfa.size(); i += 2) {
      const label = textOf(resolve(context, xfa.get(i)));
      if (label === 'datasets') {
        const stream = resolve(context, xfa.get(i + 1));
        if (stream instanceof PDFStream) xml = streamText(stream);
        break;
      }
    }
    if (!xml) return { ok: false, reason: 'the datasets packet is missing' };
    return verifyXfaDatasetsXml(xml, originalXml, expectedUpdates, options);
  } catch {
    return { ok: false, reason: 'the XFA datasets packet could not be read' };
  }
}

function escapeXmlText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const XFA_DATA_RE = /<((?:[\w.-]+:)?)data(?:\s[^>]*)?>([\s\S]*)<\/\1data\s*>/;

function xfaLocalName(name) {
  return name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : name;
}

function countLeafOccurrences(dataXml, localName) {
  const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const paired = new RegExp(`<(?:[\\w.-]+:)?${escaped}(?:\\s[^>]*)?>[^<]*<\\/(?:[\\w.-]+:)?${escaped}\\s*>`, 'g');
  const selfClosing = new RegExp(`<(?:[\\w.-]+:)?${escaped}(?:\\s[^>]*?)?\\s*\\/>`, 'g');
  return (dataXml.match(paired) || []).length + (dataXml.match(selfClosing) || []).length;
}

/** Number of text-only leaf elements with this name inside datasets <data>. */
export function xfaDataLeafCount(datasetsXml, fieldName) {
  if (!datasetsXml || !fieldName) return 0;
  const match = XFA_DATA_RE.exec(datasetsXml);
  if (!match) return 0;
  return countLeafOccurrences(match[2], xfaLocalName(fieldName));
}

/**
 * Returns true when every given field name occurs as exactly one text-only
 * leaf inside the datasets <data> subtree (never in LOV lookup lists).
 */
export function xfaDataUpdateCapability(datasetsXml, fieldNames) {
  if (!datasetsXml || !Array.isArray(fieldNames) || fieldNames.length === 0) return false;
  const match = XFA_DATA_RE.exec(datasetsXml);
  if (!match) return false;
  const dataXml = match[2];
  for (const fieldName of fieldNames) {
    if (!fieldName) return false;
    if (countLeafOccurrences(dataXml, xfaLocalName(fieldName)) !== 1) return false;
  }
  return true;
}

function findXfaLeafMatches(dataXml, localName) {
  const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const leafRe = new RegExp(
    `<((?:[\\w.-]+:)?)${escaped}((?:\\s[^>]*?)?)(?:\\/>|>([^<]*)<\\/(?:[\\w.-]+:)?${escaped}\\s*>)`,
    'g',
  );
  const matches = [];
  let match;
  while ((match = leafRe.exec(dataXml)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length, prefix: match[1] || '', attrs: match[2] || '' });
  }
  return matches;
}

/**
 * Writes field values ONLY into text-only leaf elements inside the datasets
 * <data> subtree (LOV tables and other packets stay untouched). Returns new PDF
 * bytes, or null when the structure is not safe to update unambiguously.
 * Used only for documents whose PDF.js serializeXfaData path failed the
 * persistence probe and whose controls all map to unique data leaves.
 */
export async function updateXfaDatasetsPdf(bytes, updates) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: false });
  } catch {
    return null;
  }
  try {
    const context = doc.context;
    const acro = resolve(context, doc.catalog.get(name('AcroForm')));
    if (!(acro instanceof PDFDict)) return null;
    const xfa = resolve(context, acro.get(name('XFA')));
    if (!(xfa instanceof PDFArray)) return null;
    let datasetItem = null;
    let datasetIndex = -1;
    for (let i = 0; i + 1 < xfa.size(); i += 2) {
      const label = textOf(resolve(context, xfa.get(i)));
      if (label === 'datasets') {
        datasetIndex = i + 1;
        datasetItem = xfa.get(i + 1);
        break;
      }
    }
    if (datasetIndex < 0 || datasetItem === null || datasetItem === undefined) return null;
    const stream = resolve(context, datasetItem);
    if (!(stream instanceof PDFStream)) return null;
    const xml = streamText(stream);
    const match = XFA_DATA_RE.exec(xml);
    if (!match) return null;

    const entries = Object.entries(updates || {});
    if (entries.length === 0) return new Uint8Array(bytes);
    let dataXml = match[2];
    for (const [fieldName, rawUpdate] of entries) {
      const local = xfaLocalName(fieldName);
      if (!local) return null;
      const isObject = rawUpdate !== null && typeof rawUpdate === 'object' && !Array.isArray(rawUpdate);
      const rawValue = isObject ? rawUpdate.value : rawUpdate;
      const requestedIndex = isObject && Number.isInteger(rawUpdate.occurrence) ? rawUpdate.occurrence : null;
      const value = escapeXmlText(rawValue === undefined || rawValue === null ? '' : rawValue);
      const leaves = findXfaLeafMatches(dataXml, local);
      if (leaves.length === 0) return null;
      const index = requestedIndex === null ? (leaves.length === 1 ? 0 : -1) : requestedIndex;
      if (index < 0 || index >= leaves.length) return null;
      const leaf = leaves[index];
      const replacement = `<${leaf.prefix}${local}${leaf.attrs}>${value}</${leaf.prefix}${local}>`;
      dataXml = dataXml.slice(0, leaf.start) + replacement + dataXml.slice(leaf.end);
    }
    const openingEnd = match[0].indexOf('>') + 1;
    const closingStart = match[0].lastIndexOf('</');
    const dataStart = match.index + openingEnd;
    const dataEnd = match.index + closingStart;
    const xmlOut = xml.slice(0, dataStart) + dataXml + xml.slice(dataEnd);

    const replacement = context.stream(utf8Bytes(xmlOut));
    if (datasetItem instanceof PDFRef) context.assign(datasetItem, replacement);
    else xfa.set(datasetIndex, replacement);
    return await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  } catch {
    return null;
  }
}

const AA_ACTION_NAMES = {
  K: 'keystroke',
  F: 'format',
  V: 'validate',
  C: 'calculate',
  Bl: 'blur',
};

/** Reads field /AA (K/F/V/C/Bl). Other JavaScript actions are reported as unsupported. */
function readAdditionalActions(context, dict) {
  const supported = {};
  const unsupported = [];
  const aa = resolve(context, dict.get(name('AA')));
  if (!(aa instanceof PDFDict)) return { supported, unsupported };
  for (const key of aa.keys()) {
    const rawKey = key.asString();
    const short = rawKey.startsWith('/') ? rawKey.slice(1) : rawKey;
    const code = actionScript(context, aa.get(key));
    if (code === null) continue;
    const slot = AA_ACTION_NAMES[short];
    if (slot) {
      if (typeof supported[slot] !== 'string' || supported[slot].length === 0) {
        supported[slot] = code;
      }
    } else {
      unsupported.push(short);
    }
  }
  return { supported, unsupported };
}

/**
 * Compatibility shim for minimal hand-authored /XFA arrays that store only
 * (template) and (datasets) packet pairs. PDF.js 4.10.38 expects the Acrobat
 * layout where the first stream opens <xdp:xdp> and the last stream closes it,
 * and its XFA layout needs at least one /DR font entry for measurements.
 * Returns normalized PDF bytes, or null when the PDF is already standard or
 * cannot be normalized. Never modifies the caller's bytes.
 */
export async function normalizeMinimalXfaPdf(bytes) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: false,
      ignoreEncryption: false,
    });
  } catch {
    return null;
  }
  try {
    const context = doc.context;
    const acro = resolve(context, doc.catalog.get(name('AcroForm')));
    if (!(acro instanceof PDFDict)) return null;
    const xfa = resolve(context, acro.get(name('XFA')));
    if (!(xfa instanceof PDFArray) || xfa.size() < 2) return null;

    const pairs = [];
    for (let i = 0; i + 1 < xfa.size(); i += 2) {
      const label = textOf(resolve(context, xfa.get(i)));
      const streamObj = xfa.get(i + 1);
      pairs.push({ label, streamObj });
    }
    if (pairs.length === 0) return null;

    const firstLabel = pairs[0].label;
    const lastLabel = pairs[pairs.length - 1].label;
    // Hand-authored minimal packets use "xdp:xdp" / "</xdp:xdp>" names without
    // the Acrobat preamble/postamble convention. Only those get the fallback
    // measurement font; genuine Acrobat files with missing /DR (e.g. broken
    // samples) are left untouched so the caller reports a clear XFA error.
    const minimalWrapperNames =
      /^\s*<?xdp:xdp\s*>?\s*$/i.test(firstLabel) || /^\s*<\/?\s*xdp:xdp\s*>\s*$/i.test(lastLabel);

    let wrapped = false;
    try {
      const first = resolve(context, pairs[0].streamObj);
      const last = resolve(context, pairs[pairs.length - 1].streamObj);
      const firstText = first instanceof PDFStream ? streamText(first) : '';
      const lastText = last instanceof PDFStream ? streamText(last) : '';
      if (/<xdp:xdp[\s>]/i.test(firstText) || /<\/xdp:xdp\s*>/i.test(lastText)) wrapped = true;
      if (pairs.length >= 3 && /^(preamble|postamble)$/i.test(firstLabel) && /^(preamble|postamble)$/i.test(lastLabel)) {
        wrapped = true;
      }
    } catch {
      return null;
    }
    if (wrapped && !minimalWrapperNames) return null;

    if (!wrapped) {
      const openXml =
        '<?xml version="1.0" encoding="UTF-8"?>\n<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/" timeStamp="2026-01-01T00:00:00Z" uuid="00000000-0000-4000-8000-000000000000">';
      const closeXml = '</xdp:xdp>';
      const nextArray = context.obj([]);
      const addPair = (label, streamObj) => {
        nextArray.push(PDFString.of(label));
        nextArray.push(streamObj);
      };
      addPair('preamble', context.register(context.stream(utf8Bytes(openXml))));
      pairs.forEach((pair, index) => {
        const fallbackLabel = index === 0 ? 'template' : index === 1 ? 'datasets' : `packet${index}`;
        addPair(pair.label || fallbackLabel, pair.streamObj);
      });
      addPair('postamble', context.register(context.stream(utf8Bytes(closeXml))));
      acro.set(name('XFA'), nextArray);
    }

    // Provide a minimal measurement font when the minimal file has no /DR.
    let dr = resolve(context, acro.get(name('DR')));
    const makeHelvetica = () =>
      context.obj({
        Type: name('Font'),
        Subtype: name('Type1'),
        BaseFont: name('Helvetica'),
        Encoding: name('WinAnsiEncoding'),
      });
    if (!(dr instanceof PDFDict)) {
      acro.set(name('DR'), context.obj({ Font: context.obj({ Helvetica: makeHelvetica() }) }));
    } else {
      let fontDict = resolve(context, dr.get(name('Font')));
      if (!(fontDict instanceof PDFDict)) {
        fontDict = context.obj({});
        dr.set(name('Font'), fontDict);
      }
      if (!fontDict.has(name('Helvetica')) && fontDict.keys().length === 0) {
        fontDict.set(name('Helvetica'), makeHelvetica());
      }
    }

    return await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  } catch {
    return null;
  }
}

function utf8Bytes(text) {
  return new TextEncoder().encode(String(text));
}

function collectNameTree(context, node, out, depth) {
  if (!(node instanceof PDFDict) || depth > 32) return;
  const namesArr = resolve(context, node.get(name('Names')));
  if (namesArr instanceof PDFArray) {
    for (let i = 0; i + 1 < namesArr.size(); i += 2) {
      const label = textOf(resolve(context, namesArr.get(i)));
      const action = resolve(context, namesArr.get(i + 1));
      const code = actionScript(context, action);
      if (code !== null) {
        out.push({ name: `document:${label || `script-${out.length + 1}`}`, code });
      }
    }
  }
  const kids = resolve(context, node.get(name('Kids')));
  if (kids instanceof PDFArray) {
    for (let i = 0; i < kids.size(); i += 1) {
      const kid = resolve(context, kids.get(i));
      if (kid instanceof PDFDict) collectNameTree(context, kid, out, depth + 1);
    }
  }
}

/**
 * Extracts form action scripts from PDF bytes.
 * Returns { docScripts: [{name, code}], fields: { [name]: { actions } }, calcOrder: [names], warnings: [strings] }.
 */
export async function extractPdfActions(bytes) {
  const warnings = [];
  const fields = Object.create(null);
  const docScripts = [];
  const calcOrder = [];
  const xfa = {
    present: false,
    hasAcroFormFields: false,
    hasNeedsRendering: false,
    hasDatasets: false,
    datasetValues: Object.create(null),
    datasetsXml: '',
  };

  let doc;
  try {
    doc = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: false,
      ignoreEncryption: false,
    });
  } catch (error) {
    warnings.push(
      `PDF scripts could not be extracted from this file (${error && error.name ? error.name : 'parse error'}); script-based validation and calculations are unverified.`,
    );
    return { docScripts, fields, calcOrder, warnings, xfa };
  }

  const context = doc.context;
  const refToName = new Map();

  // Document-level JavaScript: catalog /Names /JavaScript name tree and /OpenAction.
  try {
    const catalog = doc.catalog;
    const names = resolve(context, catalog.get(name('Names')));
    if (names instanceof PDFDict) {
      const jsTree = resolve(context, names.get(name('JavaScript')));
      if (jsTree instanceof PDFDict) collectNameTree(context, jsTree, docScripts, 0);
    }
    const openAction = resolve(context, catalog.get(name('OpenAction')));
    if (openAction instanceof PDFDict) {
      const code = actionScript(context, openAction);
      if (code !== null && code.trim() !== '') docScripts.push({ name: 'document:OpenAction', code });
    } else if (openAction instanceof PDFArray) {
      for (let i = 0; i < openAction.size(); i += 1) {
        const code = actionScript(context, openAction.get(i));
        if (code !== null && code.trim() !== '') {
          docScripts.push({ name: 'document:OpenAction', code });
          break;
        }
      }
    }
    const docAA = resolve(context, catalog.get(name('AA')));
    if (docAA instanceof PDFDict) {
      for (const key of docAA.keys()) {
        const code = actionScript(context, docAA.get(key));
        if (code !== null) {
          const rawKey = key.asString();
          warnings.push(
            `Document action ${rawKey.startsWith('/') ? rawKey.slice(1) : rawKey} contains JavaScript that is not run automatically; it was skipped.`,
          );
        }
      }
    }
  } catch (error) {
    warnings.push(
      `Document-level JavaScript could not be fully read (${error && error.message ? error.message : 'parse error'}); script-based validation and calculations may be incomplete.`,
    );
  }

  let fieldIndex = 0;

  function walkField(item, parentParts, inheritedActions, inheritedUnsupported, inheritedLabel, depth) {
    if (depth > 64) return;
    const dict = resolve(context, item);
    if (!(dict instanceof PDFDict)) return;
    const itemKey = keyOf(item);
    const partial = textOf(resolve(context, dict.get(name('T'))));
    const parts = partial ? parentParts.concat(partial) : parentParts;
    const fullName = parts.join('.');
    if (itemKey && fullName) refToName.set(itemKey, fullName);

    const own = readAdditionalActions(context, dict);
    const mergedInherited = { ...inheritedActions };
    const inheritedUnsupportedSet = new Set(inheritedUnsupported);

    // /TU (user-friendly alternate field name), inherited from parent fields;
    // a widget annotation's own /TU takes precedence.
    const ownTU = textOf(resolve(context, dict.get(name('TU')))).trim();
    const effectiveLabel = ownTU || inheritedLabel || '';

    const kids = resolve(context, dict.get(name('Kids')));
    const childFieldRefs = [];
    const widgetActions = {};
    let widgetLabel = '';
    let mergedUnsupported = new Set(inheritedUnsupportedSet);
    for (const key of own.unsupported) mergedUnsupported.add(key);

    if (kids instanceof PDFArray) {
      for (let i = 0; i < kids.size(); i += 1) {
        const kidItem = kids.get(i);
        const kid = resolve(context, kidItem);
        if (!(kid instanceof PDFDict)) continue;
        const kidT = textOf(resolve(context, kid.get(name('T'))));
        const subtype = resolve(context, kid.get(name('Subtype')));
        const isWidget = subtype instanceof PDFName && subtype.asString() === '/Widget';
        const kidKids = resolve(context, kid.get(name('Kids')));
        const hasFieldChildren = kidKids instanceof PDFArray && kidKids.size() > 0 && !kid.has(name('Rect'));
        if (kidT || (!isWidget && hasFieldChildren)) {
          childFieldRefs.push(kidItem);
        } else {
          const w = readAdditionalActions(context, kid);
          Object.assign(widgetActions, w.supported);
          for (const key of w.unsupported) mergedUnsupported.add(key);
          const kidTU = textOf(resolve(context, kid.get(name('TU')))).trim();
          if (kidTU) widgetLabel = kidTU;
        }
      }
    }

    if (childFieldRefs.length > 0) {
      // Non-terminal field: its /AA entries act as defaults for child fields.
      const combinedInherited = { ...mergedInherited, ...own.supported };
      for (const childRef of childFieldRefs) {
        walkField(childRef, parts, combinedInherited, Array.from(mergedUnsupported), effectiveLabel, depth + 1);
      }
      return;
    }

    if (!fullName) return;

    let entry = fields[fullName];
    if (!entry) {
      entry = {
        name: fullName,
        actions: {},
        unsupported: [],
        order: fieldIndex,
        label: '',
      };
      fieldIndex += 1;
      fields[fullName] = entry;
    }
    if (widgetLabel || effectiveLabel) {
      entry.label = widgetLabel || effectiveLabel;
    }
    const combined = {
      ...mergedInherited,
      ...own.supported,
      ...widgetActions,
    };
    for (const [slot, code] of Object.entries(combined)) {
      if (typeof code === 'string' && code.trim() !== '' && !entry.actions[slot]) {
        entry.actions[slot] = code;
      }
    }
    for (const key of mergedUnsupported) {
      if (!entry.unsupported.includes(key)) entry.unsupported.push(key);
    }
  }

  try {
    const acroForm = resolve(context, doc.catalog.get(name('AcroForm')));
    if (acroForm instanceof PDFDict) {
      const rawFields = resolve(context, acroForm.get(name('Fields')));
      if (rawFields instanceof PDFArray) {
        if (rawFields.size() > 0) xfa.hasAcroFormFields = true;
        for (let i = 0; i < rawFields.size(); i += 1) {
          walkField(rawFields.get(i), [], {}, [], '', 0);
        }
      }
      // Raw XFA detection: AcroForm /XFA is a non-empty stream or a non-empty
      // array of name/stream pairs (datasets packet matters for editable saves).
      try {
        const xfaEntry = resolve(context, acroForm.get(name('XFA')));
        if (xfaEntry instanceof PDFArray && xfaEntry.size() > 0) {
          xfa.present = true;
          for (let i = 0; i + 1 < xfaEntry.size(); i += 2) {
            const label = textOf(resolve(context, xfaEntry.get(i)));
            if (label === 'datasets') {
              xfa.hasDatasets = true;
              try {
                const datasetStream = resolve(context, xfaEntry.get(i + 1));
                if (datasetStream instanceof PDFStream) {
                  xfa.datasetsXml = streamText(datasetStream);
                  xfa.datasetValues = parseDatasetValues(xfa.datasetsXml);
                }
              } catch {
                /* dataset values are used only to seed checkbox/radio/date display */
              }
            }
          }
        } else if (xfaEntry instanceof PDFStream) {
          const text = streamText(xfaEntry);
          if (text && text.length > 0) xfa.present = true;
        }
        const needsRendering = resolve(context, doc.catalog.get(name('NeedsRendering')));
        if (needsRendering instanceof PDFBool && typeof needsRendering.asBoolean === 'function' && needsRendering.asBoolean()) {
          xfa.hasNeedsRendering = true;
        }
      } catch {
        /* XFA probing is best-effort; PDF.js metadata is the fallback. */
      }
      const co = resolve(context, acroForm.get(name('CO')));
      if (co instanceof PDFArray) {
        for (let i = 0; i < co.size(); i += 1) {
          const refKey = keyOf(co.get(i));
          const fieldName = refKey ? refToName.get(refKey) : null;
          if (fieldName && !calcOrder.includes(fieldName)) calcOrder.push(fieldName);
        }
      }
    }
  } catch (error) {
    warnings.push(
      `Form field actions could not be fully read (${error && error.message ? error.message : 'parse error'}); some script-based validation or calculations may be missing.`,
    );
  }

  for (const entry of Object.values(fields)) {
    if (entry.unsupported.length > 0) {
      warnings.push(
        `Field "${entry.name}" uses unsupported action(s): ${entry.unsupported.join(', ')}. They were not run.`,
      );
    }
    delete entry.unsupported;
  }

  return { docScripts, fields, calcOrder, warnings, xfa };
}
