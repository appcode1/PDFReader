#!/usr/bin/env node
/**
 * Independent raw-byte evidence summary for XFA saved copies (no pdf-lib).
 * Usage: node scripts/summarize-xfa-saved.mjs <savedDir>
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractRawDatasetsXml,
  extractRawTemplateXml,
  diffXmlTrees,
  canonicalizeXml,
  findXmlElementByName,
  inspectActiveXfaDatasets,
  inspectXfaWithPdfjs,
  decodeXmlTextEntities,
} from '../tests/xfa-raw.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QA_ROOT = path.resolve(__dirname, '..');
const savedDir = path.resolve(process.argv[2] || path.join(QA_ROOT, 'evidence', 'xfa-prefreeze-4399', 'saved-copies'));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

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
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else if (esc === '\r') {
      if (literal[i + 1] === '\n') i += 1;
    } else if (esc !== '\n') out += esc;
  }
  return out;
}
function extractRawPdfNameValues(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  const values = [];
  const re = /\/V\s*(?:\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]+>)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const token = match[0].replace(/^\/V\s*/, '');
    values.push(token.startsWith('<') ? decodePdfHex(token.slice(1, -1)) : decodePdfLiteral(token.slice(1, -1)));
  }
  return values;
}
function compactResolution(resolution) {
  return {
    offsetStreamOffset: resolution.offsetStreamOffset,
    offsetEncoding: resolution.offsetEncoding,
    offsetLength: resolution.offsetLength,
    catalogLength: resolution.catalogLength,
    catalogMatchesOffset: resolution.catalogMatchesOffset,
    catalogError: resolution.catalogError,
  };
}
function splitAroundData(xml) {
  const m = /<xfa:data(?:\s|>)/.exec(xml);
  if (!m) return null;
  const closeTag = '</xfa:data>';
  const close = xml.indexOf(closeTag, m.index);
  return {
    prefix: xml.slice(0, m.index),
    data: xml.slice(m.index, close + closeTag.length),
    suffix: xml.slice(close + closeTag.length),
  };
}
function findPredicate(node, pred) {
  if (!node) return null;
  if (pred(node)) return node;
  for (const child of node.children || []) {
    const found = findPredicate(child, pred);
    if (found) return found;
  }
  return null;
}

const unsignedPath = path.join(savedDir, 'xfa_filled_unsigned-filled.pdf');
const unsignedSaved = readFileSync(unsignedPath);
const unsignedSourcePath = path.join(QA_ROOT, 'fixtures', 'samples', 'xfa_filled_unsigned.pdf');
const unsignedSource = readFileSync(unsignedSourcePath);
const uBefore = extractRawDatasetsXml(unsignedSource);
const uAfter = extractRawDatasetsXml(unsignedSaved);
const uDiff = diffXmlTrees(uBefore, uAfter);
const uPartsBefore = splitAroundData(uBefore);
const uPartsAfter = splitAroundData(uAfter);
const lovBefore = findXmlElementByName(canonicalizeXml(uBefore), 'LOVFile');
const lovAfter = findXmlElementByName(canonicalizeXml(uAfter), 'LOVFile');
const other04Before = findPredicate(lovBefore, (n) => n.name === 'Other' && n.attrs.lic === '04');
const other04After = findPredicate(lovAfter, (n) => n.name === 'Other' && n.attrs.lic === '04');
const uPdfjs = await inspectXfaWithPdfjs(unsignedSaved);

const unsignedReport = {
  savedPath: unsignedPath,
  savedBytes: unsignedSaved.length,
  savedSha256: sha256(unsignedSaved),
  sourcePath: unsignedSourcePath,
  sourceBytes: unsignedSource.length,
  sourceSha256: sha256(unsignedSource),
  activeDatasets: compactResolution(inspectActiveXfaDatasets(unsignedSaved)),
  sourceDatasetsResolution: compactResolution(inspectActiveXfaDatasets(unsignedSource)),
  templateUnchanged: extractRawTemplateXml(unsignedSaved) === extractRawTemplateXml(unsignedSource),
  changedNodes: uDiff.changes,
  unchangedElements: uDiff.unchangedElements,
  beforeElements: uDiff.beforeElements,
  afterElements: uDiff.afterElements,
  prefixBefore: {
    rawBytes: uPartsBefore.prefix.length,
    decodedSha256: sha256(Buffer.from(decodeXmlTextEntities(uPartsBefore.prefix), 'utf8')),
  },
  prefixAfter: {
    rawBytes: uPartsAfter.prefix.length,
    rawByteIdentical: uPartsAfter.prefix === uPartsBefore.prefix,
    decodedIdentical: decodeXmlTextEntities(uPartsAfter.prefix) === decodeXmlTextEntities(uPartsBefore.prefix),
    decodedSha256: sha256(Buffer.from(decodeXmlTextEntities(uPartsAfter.prefix), 'utf8')),
  },
  suffixByteIdentical: uPartsAfter.suffix === uPartsBefore.suffix,
  lovFileDeepEqual: JSON.stringify(lovBefore) === JSON.stringify(lovAfter),
  lovFileChildren: lovBefore ? lovBefore.children.length : null,
  otherLic04PresentAfter: Boolean(other04After),
  otherLic04ChildrenAfter: other04After ? other04After.children.length : null,
  otherLic04JsonEqual: JSON.stringify(other04Before) === JSON.stringify(other04After),
  editsPresent: {
    PAFamilyName: uAfter.includes('<PAFamilyName>TESTFAMILY</PAFamilyName>'),
    UCI: uAfter.includes('<UCI>987654321</UCI>'),
    LangPref02: uAfter.includes('<LangPref>02</LangPref>'),
    oldValuesGone:
      !uAfter.includes('<PAFamilyName>Euler</PAFamilyName>') &&
      !uAfter.includes('<UCI>123456789</UCI>') &&
      !uAfter.includes('<LangPref>01</LangPref>'),
  },
  pdfjsEnableXfaReopen: {
    pageCount: uPdfjs.pageCount,
    controlCount: uPdfjs.controls.length,
    PAFamilyName: uPdfjs.controls.find((c) => c.fieldName === 'PAFamilyName')?.value,
    UCI: uPdfjs.controls.find((c) => c.fieldName === 'UCI' && c.value === '987654321')?.value,
    LangPref: uPdfjs.controls.find((c) => c.fieldName === 'LangPref')?.value,
    sponsorDOBYear: uPdfjs.controls.find(
      (c) => c.fieldName === 'DOBYear' && /Person you are sponsoring Date of Birth Year/i.test(c.label),
    )?.value,
  },
};

const hybrids = [];
for (const entry of [
  {
    label: 'generated/xfa-hybrid.pdf',
    sourcePath: path.join(QA_ROOT, 'fixtures', 'generated', 'xfa-hybrid.pdf'),
    savedPath: path.join(savedDir, 'xfa-hybrid-filled.pdf'),
    sourceEditBefore: 'Ada Lovelace',
    expectedEdit: 'Hybrid Kit Edit',
  },
  {
    label: 'samples/hybrid-test.pdf',
    sourcePath: path.join(QA_ROOT, 'fixtures', 'samples', 'hybrid-test.pdf'),
    savedPath: path.join(savedDir, 'hybrid-test-filled.pdf'),
    sourceEditBefore: 'XFA-ONLY-NAME',
    expectedEdit: 'HYBRID EDIT',
  },
]) {
  const source = readFileSync(entry.sourcePath);
  const saved = readFileSync(entry.savedPath);
  const before = extractRawDatasetsXml(source);
  const after = extractRawDatasetsXml(saved);
  const diff = diffXmlTrees(before, after);
  const rawV = extractRawPdfNameValues(saved);
  hybrids.push({
    label: entry.label,
    sourcePath: entry.sourcePath,
    sourceSha256: sha256(source),
    savedPath: entry.savedPath,
    savedBytes: saved.length,
    savedSha256: sha256(saved),
    activeDatasets: compactResolution(inspectActiveXfaDatasets(saved)),
    templateUnchanged: extractRawTemplateXml(saved) === extractRawTemplateXml(source),
    changedNodes: diff.changes,
    rawAcroFormVValues: rawV,
    expectedEditInRawV: rawV.includes(entry.expectedEdit),
    datasetsAfter: after,
    datasetsContainsExpectedEdit: after.includes(entry.expectedEdit),
  });
}

console.log(JSON.stringify({ unsigned: unsignedReport, hybrids }, null, 2));
