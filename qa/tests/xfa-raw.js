/**
 * Raw PDF/XFA inspection helpers for QA.
 *
 * These helpers read saved PDF bytes directly (stream scan + zlib inflate) and
 * never call pdf-lib: pdf-lib strips /XFA when it saves a document, and the QA
 * rules require independent raw-byte verification of both AcroForm /V entries
 * and the appended xfa:datasets packet.
 */
import { inflateRawSync, inflateSync } from 'node:zlib';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

const XFA_PACKET_ROOTS =
  /^<(?:xfa:)?(datasets|template|config|localeSet|sourceSet|connectionSet|xdc|stylesheet|xdp:xdp)\b/;

function stripXmlPreamble(text) {
  return String(text)
    .replace(/^\uFEFF/, '')
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '')
    .trimStart();
}

function decodeXmlBytes(data) {
  const buf = Buffer.from(data);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    if (swapped.length % 2 === 0) swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  return buf.toString('utf8');
}

function packetKind(xml) {
  const body = stripXmlPreamble(xml);
  const match = XFA_PACKET_ROOTS.exec(body);
  return match ? match[1] : null;
}

/**
 * Scan raw PDF bytes for stream objects and return every decoded XFA packet in
 * file order. Saved files append incremental-update streams, so the LAST
 * matching packet of a kind is the current one.
 */
export function extractXfaPackets(bytes) {
  const buf = Buffer.from(bytes);
  const latin = buf.toString('latin1');
  const packets = [];
  const streamRe = /stream(?:\r\n|\n|\r)/g;
  let match;
  while ((match = streamRe.exec(latin)) !== null) {
    const dataStart = match.index + match[0].length;
    const end = latin.indexOf('endstream', dataStart);
    if (end === -1) break;
    const objStart = latin.lastIndexOf(' obj', match.index);
    let dict = latin.slice(objStart === -1 ? 0 : objStart, match.index);
    const objBody = /obj\s*([\s\S]*)$/.exec(dict);
    if (objBody) dict = objBody[1];
    let raw = buf.subarray(dataStart, end);
    if (
      raw.length >= 2 &&
      raw[raw.length - 2] === 0x0d &&
      raw[raw.length - 1] === 0x0a
    ) {
      raw = raw.subarray(0, raw.length - 2);
    } else if (raw.length >= 1 && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) {
      raw = raw.subarray(0, raw.length - 1);
    }
    const decoded = [];
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        decoded.push({ encoding: 'flate', data: inflateSync(raw) });
      } catch {
        try {
          decoded.push({ encoding: 'flate-raw', data: inflateRawSync(raw) });
        } catch {
          /* not a zlib stream */
        }
      }
    } else {
      decoded.push({ encoding: 'raw', data: raw });
    }
    for (const item of decoded) {
      const xml = decodeXmlBytes(item.data);
      const kind = packetKind(xml);
      if (!kind) continue;
      packets.push({
        kind,
        streamOffset: match.index,
        encoding: item.encoding,
        xml,
      });
    }
    // Skip past this stream's endstream so literal "stream" bytes inside an
    // uncompressed packet (or another stream) are never misread as a stream.
    streamRe.lastIndex = end + 'endstream'.length;
  }
  return packets;
}

/* ------------------------------------------------------------------ */
/* Catalog / xref resolution (raw PDF parser, no pdf-lib).             */
/* ------------------------------------------------------------------ */

function isPdfWhitespace(ch) {
  return (
    ch === '\0' ||
    ch === '\t' ||
    ch === '\n' ||
    ch === '\f' ||
    ch === '\r' ||
    ch === ' '
  );
}

function isPdfDelimiter(ch) {
  return (
    ch === '(' ||
    ch === ')' ||
    ch === '<' ||
    ch === '>' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '/' ||
    ch === '%'
  );
}

function skipPdfWhitespace(text, index) {
  let i = index;
  while (i < text.length) {
    const ch = text[i];
    if (isPdfWhitespace(ch)) {
      i += 1;
      continue;
    }
    if (ch === '%') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1;
      continue;
    }
    break;
  }
  return i;
}

function parsePdfName(text, index) {
  let i = index + 1;
  let out = '';
  while (i < text.length && !isPdfWhitespace(text[i]) && !isPdfDelimiter(text[i])) {
    if (text[i] === '#' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      out += String.fromCharCode(Number.parseInt(text.slice(i + 1, i + 3), 16));
      i += 3;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return [out, i];
}

function parsePdfLiteralString(text, index) {
  let i = index + 1;
  let depth = 1;
  let out = '';
  while (i < text.length) {
    const ch = text[i];
    i += 1;
    if (ch === '\\') {
      if (i >= text.length) break;
      const esc = text[i];
      i += 1;
      if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else if (esc === 'b') out += '\b';
      else if (esc === 'f') out += '\f';
      else if (esc === '\r') {
        if (text[i] === '\n') i += 1;
      } else if (esc === '\n') {
        /* line continuation */
      } else if (esc >= '0' && esc <= '7') {
        let oct = esc;
        for (let k = 0; k < 2 && text[i] >= '0' && text[i] <= '7'; k += 1) {
          oct += text[i];
          i += 1;
        }
        out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
      } else {
        out += esc;
      }
    } else if (ch === '(') {
      depth += 1;
      out += ch;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
      out += ch;
    } else {
      out += ch;
    }
  }
  return [out, i];
}

function parsePdfHexString(text, index) {
  let i = index + 1;
  let hex = '';
  while (i < text.length && text[i] !== '>') {
    if (/[0-9a-fA-F]/.test(text[i])) hex += text[i];
    i += 1;
  }
  if (i < text.length) i += 1;
  if (hex.length % 2 === 1) hex += '0';
  let out = '';
  for (let k = 0; k < hex.length; k += 2) {
    out += String.fromCharCode(Number.parseInt(hex.slice(k, k + 2), 16));
  }
  return [out, i];
}

function parsePdfDict(text, index) {
  let i = index + 2;
  const dict = Object.create(null);
  while (i < text.length) {
    i = skipPdfWhitespace(text, i);
    if (text.startsWith('>>', i)) return [dict, i + 2];
    if (text[i] !== '/') {
      // Malformed dict entry: consume one value to guarantee progress.
      const [, next] = parsePdfValue(text, i);
      i = next > i ? next : i + 1;
      continue;
    }
    const [key, afterKey] = parsePdfName(text, i);
    i = skipPdfWhitespace(text, afterKey);
    const [value, afterValue] = parsePdfValue(text, i);
    dict[key] = value;
    i = afterValue > i ? afterValue : i + 1;
  }
  return [dict, i];
}

function parsePdfValue(text, index) {
  let i = skipPdfWhitespace(text, index);
  if (i >= text.length) return [null, i];
  const ch = text[i];
  if (ch === '/') return parsePdfName(text, i);
  if (ch === '(') return parsePdfLiteralString(text, i);
  if (ch === '<') {
    if (text[i + 1] === '<') return parsePdfDict(text, i);
    return parsePdfHexString(text, i);
  }
  if (ch === '[') {
    i += 1;
    const arr = [];
    while (i < text.length) {
      i = skipPdfWhitespace(text, i);
      if (text[i] === ']') {
        i += 1;
        break;
      }
      const [value, after] = parsePdfValue(text, i);
      if (after <= i) {
        i += 1;
        continue;
      }
      arr.push(value);
      i = after;
    }
    return [arr, i];
  }
  if (text.startsWith('true', i) && isPdfDelimiter(text[i + 4] || ' ')) return [true, i + 4];
  if (text.startsWith('false', i) && isPdfDelimiter(text[i + 5] || ' ')) return [false, i + 5];
  if (text.startsWith('null', i) && isPdfDelimiter(text[i + 4] || ' ')) return [null, i + 4];
  const numMatch = /^[+-]?(?:\d+\.\d*|\.\d+|\d+)/.exec(text.slice(i, i + 48));
  if (numMatch) {
    const token = numMatch[0];
    const afterFirst = i + token.length;
    if (!token.includes('.')) {
      const firstNum = Number(token);
      const afterNumWs = skipPdfWhitespace(text, afterFirst);
      const genMatch = /^(\d+)\b/.exec(text.slice(afterNumWs, afterNumWs + 24));
      if (genMatch) {
        const afterGen = skipPdfWhitespace(text, afterNumWs + genMatch[0].length);
        const refChar = text[afterGen];
        if (
          refChar === 'R' &&
          (afterGen + 1 >= text.length || isPdfWhitespace(text[afterGen + 1]) || isPdfDelimiter(text[afterGen + 1]))
        ) {
          return [{ ref: firstNum, gen: Number(genMatch[1]) }, afterGen + 1];
        }
      }
      return [firstNum, afterFirst];
    }
    return [Number(token), afterFirst];
  }
  // Unknown keyword: consume it as a bare string.
  let end = i;
  while (end < text.length && !isPdfWhitespace(text[end]) && !isPdfDelimiter(text[end])) end += 1;
  if (end === i) end += 1;
  return [text.slice(i, end), end];
}

function decodePdfTextBytes(raw) {
  if (raw.length >= 2 && raw.charCodeAt(0) === 0xfe && raw.charCodeAt(1) === 0xff) {
    const bytes = Buffer.from(raw.slice(2), 'latin1');
    if (bytes.length % 2 === 0) bytes.swap16();
    return bytes.toString('utf16le');
  }
  if (raw.length >= 2 && raw.charCodeAt(0) === 0xff && raw.charCodeAt(1) === 0xfe) {
    return Buffer.from(raw.slice(2), 'latin1').toString('utf16le');
  }
  return raw;
}

function readPdfUint(buf, offset, width) {
  if (width === 0) return 0;
  let value = 0;
  for (let k = 0; k < width; k += 1) value = value * 256 + buf[offset + k];
  return value;
}

function applyPngPredictor(data, parms) {
  if (!parms || typeof parms !== 'object') return data;
  const predictor = Number(parms.Predictor || 1);
  if (predictor <= 1) return data;
  const colors = Number(parms.Colors || 1);
  const bits = Number(parms.BitsPerComponent || 8);
  const columns = Number(parms.Columns || 1);
  const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
  const rowLen = Math.ceil((colors * columns * bits) / 8);
  if (predictor >= 10) {
    const stride = rowLen + 1;
    const rows = Math.floor(data.length / stride);
    const out = Buffer.alloc(rows * rowLen);
    for (let r = 0; r < rows; r += 1) {
      const type = data[r * stride];
      const src = data.subarray(r * stride + 1, r * stride + stride);
      for (let c = 0; c < rowLen; c += 1) {
        const raw = src[c];
        const left = c >= bpp ? out[r * rowLen + c - bpp] : 0;
        const up = r > 0 ? out[(r - 1) * rowLen + c] : 0;
        const upLeft = r > 0 && c >= bpp ? out[(r - 1) * rowLen + c - bpp] : 0;
        let value;
        if (type === 0) value = raw;
        else if (type === 1) value = raw + left;
        else if (type === 2) value = raw + up;
        else if (type === 3) value = raw + Math.floor((left + up) / 2);
        else if (type === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          value = raw + pred;
        } else value = raw;
        out[r * rowLen + c] = value & 0xff;
      }
    }
    return out;
  }
  return data;
}

function parsePdfIndirectAt(resolver, offset) {
  const text = resolver.latin;
  let i = skipPdfWhitespace(text, offset);
  const header = /^(\d+)\s+(\d+)\s+obj\b/.exec(text.slice(i, i + 64));
  if (!header) throw new Error(`Expected indirect object at offset ${offset}`);
  i += header[0].length;
  const [value, afterValue] = parsePdfValue(text, i);
  let j = skipPdfWhitespace(text, afterValue);
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    value.ref === undefined &&
    text.startsWith('stream', j)
  ) {
    j += 6;
    if (text[j] === '\r' && text[j + 1] === '\n') j += 2;
    else if (text[j] === '\n' || text[j] === '\r') j += 1;
    let length = value.Length;
    if (length && typeof length === 'object' && length.ref !== undefined) {
      try {
        length = resolver.resolveValue(length);
      } catch {
        length = null;
      }
    }
    let dataEnd = -1;
    if (
      typeof length === 'number' &&
      Number.isInteger(length) &&
      length >= 0 &&
      j + length <= resolver.buf.length &&
      /^\s*endstream/.test(text.slice(j + length, j + length + 24))
    ) {
      dataEnd = j + length;
    }
    if (dataEnd < 0) {
      const end = text.indexOf('endstream', j);
      dataEnd = end === -1 ? text.length : end;
      while (dataEnd > j && (text[dataEnd - 1] === '\n' || text[dataEnd - 1] === '\r')) {
        dataEnd -= 1;
      }
    }
    return {
      objNum: Number(header[1]),
      gen: Number(header[2]),
      value: {
        __stream: true,
        dict: value,
        raw: resolver.buf.subarray(j, dataEnd),
      },
    };
  }
  return { objNum: Number(header[1]), gen: Number(header[2]), value };
}

function decodePdfStreamObject(resolver, stream) {
  if (!stream || !stream.__stream) throw new Error('Expected a PDF stream object');
  let filters = resolver.resolveValue(stream.dict.Filter);
  if (filters === undefined || filters === null) filters = [];
  if (!Array.isArray(filters)) filters = [filters];
  let decodeParms = resolver.resolveValue(stream.dict.DecodeParms);
  if (Array.isArray(decodeParms)) decodeParms = decodeParms.map((p) => resolver.resolveValue(p));
  let data = Buffer.from(stream.raw);
  const resolvedFilters = filters.map((filter) => resolver.resolveValue(filter));
  for (let index = 0; index < resolvedFilters.length; index += 1) {
    const filter = resolvedFilters[index];
    if (filter === 'FlateDecode' || filter === 'Fl') {
      try {
        data = inflateSync(data);
      } catch {
        data = inflateRawSync(data);
      }
      const parms = Array.isArray(decodeParms) ? decodeParms[index] : decodeParms;
      if (parms && typeof parms === 'object') data = applyPngPredictor(data, parms);
    } else {
      throw new Error(`Unsupported PDF stream filter: ${String(filter)}`);
    }
  }
  return data;
}

class PdfResolver {
  constructor(bytes) {
    this.buf = Buffer.from(bytes);
    this.latin = this.buf.toString('latin1');
    this.xref = new Map();
    this.cache = new Map();
    this.resolving = new Set();
    this.objStmCache = new Map();
    this.trailer = Object.create(null);
    this.seenXref = new Set();
    this.load();
  }

  load() {
    const index = this.latin.lastIndexOf('startxref');
    if (index === -1) throw new Error('PDF startxref not found');
    const match = /startxref\s+(\d+)/.exec(this.latin.slice(index, index + 80));
    if (!match) throw new Error('PDF startxref offset missing');
    this.loadXrefSection(Number(match[1]));
    if (this.trailer.Root === undefined) throw new Error('PDF trailer /Root missing');
  }

  addEntry(objNum, entry) {
    if (!this.xref.has(objNum)) this.xref.set(objNum, entry);
  }

  mergeTrailer(dict) {
    if (!dict || typeof dict !== 'object') return;
    for (const key of ['Root', 'Info', 'Encrypt']) {
      if (this.trailer[key] === undefined && dict[key] !== undefined) this.trailer[key] = dict[key];
    }
  }

  loadXrefSection(offset) {
    if (!Number.isFinite(offset) || offset <= 0 || offset >= this.latin.length) {
      throw new Error(`Invalid xref offset ${offset}`);
    }
    if (this.seenXref.has(offset)) return;
    this.seenXref.add(offset);
    const text = this.latin;
    const start = skipPdfWhitespace(text, offset);
    let trailerDict = null;
    let xrefStmOffset = null;
    if (text.startsWith('xref', start)) {
      let p = start + 4;
      while (true) {
        p = skipPdfWhitespace(text, p);
        if (text.startsWith('trailer', p)) {
          p = skipPdfWhitespace(text, p + 7);
          const [dict] = parsePdfValue(text, p);
          trailerDict = dict;
          break;
        }
        const header = /^(\d+)\s+(\d+)\s*/.exec(text.slice(p, p + 48));
        if (!header) throw new Error(`Malformed classic xref subsection at offset ${p}`);
        const firstObj = Number(header[1]);
        const count = Number(header[2]);
        p += header[0].length;
        for (let k = 0; k < count; k += 1) {
          p = skipPdfWhitespace(text, p);
          const entryMatch = /^(\d+)\s+(\d+)\s+([nf])\b/.exec(text.slice(p, p + 48));
          if (!entryMatch) throw new Error(`Malformed classic xref entry near offset ${p}`);
          const objNum = firstObj + k;
          if (entryMatch[3] === 'n') {
            this.addEntry(objNum, {
              type: 'normal',
              offset: Number(entryMatch[1]),
              gen: Number(entryMatch[2]),
            });
          } else {
            this.addEntry(objNum, { type: 'free' });
          }
          p += entryMatch[0].length;
        }
      }
      if (trailerDict && trailerDict.XRefStm !== undefined) {
        xrefStmOffset = Number(this.resolveValue(trailerDict.XRefStm));
      }
    } else {
      const parsed = parsePdfIndirectAt(this, start);
      if (!parsed.value || !parsed.value.__stream) {
        throw new Error(`Expected xref stream object at offset ${start}`);
      }
      const stream = parsed.value;
      trailerDict = stream.dict;
      const data = decodePdfStreamObject(this, stream);
      const w = this.resolveValue(stream.dict.W);
      if (!Array.isArray(w) || w.length < 3) throw new Error('xref stream missing /W');
      const widths = w.map((value) => Number(this.resolveValue(value)));
      const size = Number(this.resolveValue(stream.dict.Size));
      let index = this.resolveValue(stream.dict.Index);
      if (!Array.isArray(index)) index = [0, size];
      const entryLen = widths[0] + widths[1] + widths[2];
      let pos = 0;
      for (let idx = 0; idx + 1 < index.length; idx += 2) {
        const firstObj = Number(index[idx]);
        const count = Number(index[idx + 1]);
        for (let k = 0; k < count; k += 1) {
          if (pos + entryLen > data.length) throw new Error('xref stream data truncated');
          const type = widths[0] === 0 ? 1 : readPdfUint(data, pos, widths[0]);
          pos += widths[0];
          const f2 = readPdfUint(data, pos, widths[1]);
          pos += widths[1];
          const f3 = readPdfUint(data, pos, widths[2]);
          pos += widths[2];
          const objNum = firstObj + k;
          if (type === 1) this.addEntry(objNum, { type: 'normal', offset: f2, gen: f3 });
          else if (type === 2) this.addEntry(objNum, { type: 'compressed', objStm: f2, index: f3 });
          else this.addEntry(objNum, { type: 'free' });
        }
      }
    }
    if (trailerDict && typeof trailerDict === 'object') this.mergeTrailer(trailerDict);
    const prevRaw = trailerDict && typeof trailerDict === 'object' ? trailerDict.Prev : undefined;
    const prev = prevRaw === undefined ? null : Number(this.resolveValue(prevRaw));
    if (xrefStmOffset !== null && Number.isFinite(xrefStmOffset)) this.loadXrefSection(xrefStmOffset);
    if (prev !== null && Number.isFinite(prev)) this.loadXrefSection(prev);
  }

  resolveValue(value) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.prototype.hasOwnProperty.call(value, 'ref')
    ) {
      return this.getObject(value.ref);
    }
    return value;
  }

  getObject(objNum) {
    if (this.cache.has(objNum)) return this.cache.get(objNum);
    if (this.resolving.has(objNum)) throw new Error(`Circular PDF reference for object ${objNum}`);
    const entry = this.xref.get(objNum);
    if (!entry || entry.type === 'free') throw new Error(`PDF object ${objNum} not in xref`);
    this.resolving.add(objNum);
    try {
      let value;
      if (entry.type === 'normal') {
        value = parsePdfIndirectAt(this, entry.offset).value;
      } else if (entry.type === 'compressed') {
        value = this.getObjectFromObjectStream(entry.objStm, objNum);
      } else {
        throw new Error(`Unknown xref entry type for object ${objNum}`);
      }
      this.cache.set(objNum, value);
      return value;
    } finally {
      this.resolving.delete(objNum);
    }
  }

  getObjectFromObjectStream(stmNum, objNum) {
    let map = this.objStmCache.get(stmNum);
    if (!map) {
      const stmRaw = this.resolveValue({ ref: stmNum });
      if (!stmRaw || !stmRaw.__stream) throw new Error(`Object stream ${stmNum} is not a stream`);
      const data = decodePdfStreamObject(this, stmRaw);
      const text = data.toString('latin1');
      const n = Number(this.resolveValue(stmRaw.dict.N));
      const first = Number(this.resolveValue(stmRaw.dict.First));
      const nums = text
        .slice(0, first)
        .trim()
        .split(/\s+/)
        .map(Number);
      map = new Map();
      for (let k = 0; k < n; k += 1) {
        const objectNum = nums[2 * k];
        const relOffset = nums[2 * k + 1];
        if (!Number.isFinite(objectNum) || !Number.isFinite(relOffset)) continue;
        const [value] = parsePdfValue(text, first + relOffset);
        map.set(objectNum, value);
      }
      this.objStmCache.set(stmNum, map);
    }
    if (!map.has(objNum)) throw new Error(`PDF object ${objNum} not in object stream ${stmNum}`);
    return map.get(objNum);
  }
}

/** Resolve the active XFA packet of a kind via trailer /Root -> AcroForm -> /XFA. */
export function resolveCatalogXfaPacketXml(bytes, kind) {
  const resolver = new PdfResolver(bytes);
  const root = resolver.resolveValue(resolver.trailer.Root);
  if (!root || typeof root !== 'object' || Array.isArray(root) || root.__stream) {
    throw new Error('PDF catalog is not a dictionary');
  }
  const acroRaw = root.AcroForm;
  if (acroRaw === undefined) return null;
  const acro = resolver.resolveValue(acroRaw);
  if (!acro || typeof acro !== 'object' || Array.isArray(acro) || acro.__stream) return null;
  const xfaRaw = acro.XFA;
  if (xfaRaw === undefined) return null;
  const xfa = resolver.resolveValue(xfaRaw);
  const wanted = String(kind).toLowerCase();
  if (Array.isArray(xfa)) {
    for (let i = 0; i + 1 < xfa.length; i += 2) {
      const labelValue = resolver.resolveValue(xfa[i]);
      if (typeof labelValue !== 'string') continue;
      const label = decodePdfTextBytes(labelValue).replace(/^\uFEFF/, '').trim().toLowerCase();
      if (label !== wanted) continue;
      const stream = resolver.resolveValue(xfa[i + 1]);
      if (!stream || !stream.__stream) throw new Error(`XFA ${kind} entry is not a stream`);
      return decodeXmlBytes(decodePdfStreamObject(resolver, stream));
    }
    return null;
  }
  if (xfa && xfa.__stream) {
    const whole = decodeXmlBytes(decodePdfStreamObject(resolver, xfa));
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<(?:xfa:)?${escaped}\\b[\\s\\S]*?</(?:xfa:)?${escaped}\\s*>`);
    const match = re.exec(whole);
    return match ? match[0] : null;
  }
  return null;
}

/** Newest packet by raw file offset (highest-offset stream scan). */
export function extractOffsetXfaPacketXml(bytes, kind) {
  const matching = extractXfaPackets(bytes).filter((packet) => packet.kind === kind);
  if (!matching.length) return null;
  return matching[matching.length - 1].xml;
}

/**
 * Resolve an XFA packet under the current catalog, cross-check it against the
 * highest-offset packet, and throw on any catalog-versus-offset mismatch.
 */
export function extractRawXfaPacketXml(bytes, kind) {
  const offsetPackets = extractXfaPackets(bytes).filter((packet) => packet.kind === kind);
  const latestOffset = offsetPackets.length ? offsetPackets[offsetPackets.length - 1] : null;
  let catalogXml = null;
  try {
    catalogXml = resolveCatalogXfaPacketXml(bytes, kind);
  } catch (error) {
    throw new Error(`Catalog resolution for XFA ${kind} packet failed: ${error?.message || error}`);
  }
  if (catalogXml !== null) {
    if (latestOffset && catalogXml !== latestOffset.xml) {
      throw new Error(
        `Catalog-versus-offset mismatch for XFA ${kind} packet: catalog stream ` +
          `(${catalogXml.length} chars) differs from highest-offset stream@${latestOffset.streamOffset} ` +
          `(${latestOffset.xml.length} chars)`,
      );
    }
    return catalogXml;
  }
  return latestOffset ? latestOffset.xml : null;
}

/** Detailed active-datasets resolution report for pre-freeze evidence. */
export function inspectActiveXfaDatasets(bytes) {
  const offsetPackets = extractXfaPackets(bytes).filter((packet) => packet.kind === 'datasets');
  const latest = offsetPackets.length ? offsetPackets[offsetPackets.length - 1] : null;
  let catalogXml = null;
  let catalogError = null;
  try {
    catalogXml = resolveCatalogXfaPacketXml(bytes, 'datasets');
  } catch (error) {
    catalogError = String(error?.message || error);
  }
  return {
    offsetXml: latest ? latest.xml : null,
    offsetStreamOffset: latest ? latest.streamOffset : null,
    offsetEncoding: latest ? latest.encoding : null,
    catalogXml,
    catalogError,
    catalogMatchesOffset: Boolean(catalogXml !== null && latest && catalogXml === latest.xml),
    catalogLength: catalogXml !== null ? catalogXml.length : null,
    offsetLength: latest ? latest.xml.length : null,
  };
}

/** Decode the active xfa:datasets XML packet from raw saved PDF bytes. */
export function extractRawDatasetsXml(bytes) {
  return extractRawXfaPacketXml(bytes, 'datasets');
}

/** Decode the active template packet from raw PDF bytes. */
export function extractRawTemplateXml(bytes) {
  return extractRawXfaPacketXml(bytes, 'template');
}

/* ------------------------------------------------------------------ */
/* Minimal XML parser (entities decoded, comments/PIs ignored).        */
/* ------------------------------------------------------------------ */

function decodeXmlEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    switch (body) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return whole;
    }
  });
}

export function decodeXmlTextEntities(text) {
  return decodeXmlEntities(text);
}

function parseAttributes(source) {
  const attrs = Object.create(null);
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attrRe.exec(source)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] !== undefined ? match[2] : match[3]);
  }
  return attrs;
}

/**
 * Parse XML into a plain tree. Tolerates the source samples' technically
 * malformed bare '&' in text (left literal) and ignores comments and PIs.
 */
export function parseXmlTree(xml) {
  const text = String(xml).replace(/^\uFEFF/, '');
  const doc = { name: '#document', attrs: Object.create(null), text: '', children: [] };
  const stack = [doc];
  const len = text.length;
  let i = 0;
  const appendText = (raw) => {
    if (!raw) return;
    stack[stack.length - 1].text += decodeXmlEntities(raw);
  };
  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      appendText(text.slice(i));
      break;
    }
    if (lt > i) appendText(text.slice(i, lt));
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      appendText(text.slice(lt + 9, end === -1 ? len : end));
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      // DOCTYPE or similar declaration (no internal subset expected in XFA).
      const end = text.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < len) {
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    const body = text.slice(lt + 1, j);
    if (body.startsWith('/')) {
      const name = body.slice(1).trim();
      // Pop to the matching open element (tolerates stray whitespace).
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
    } else {
      const selfClosing = /\/\s*$/.test(body);
      const content = selfClosing ? body.replace(/\/\s*$/, '') : body;
      const nameMatch = /^([^\s/>]+)/.exec(content);
      if (nameMatch) {
        const name = nameMatch[1];
        const attrs = parseAttributes(content.slice(name.length));
        const node = { name, attrs, text: '', children: [] };
        stack[stack.length - 1].children.push(node);
        if (!selfClosing) stack.push(node);
      }
    }
    i = j + 1;
  }
  return doc;
}

/** Canonical tree: sorted attributes, whitespace-only text between elements dropped. */
export function canonicalizeXmlTree(node) {
  const attrs = {};
  for (const key of Object.keys(node.attrs || {}).sort()) attrs[key] = node.attrs[key];
  const children = (node.children || []).map(canonicalizeXmlTree);
  let text = node.text || '';
  if (children.length > 0 && text.trim() === '') text = '';
  return { name: node.name, attrs, text, children };
}

export function canonicalizeXml(xml) {
  return canonicalizeXmlTree(parseXmlTree(xml));
}

/**
 * Find the first element matching a slash-separated sequence of tag names
 * (optional [n] occurrence index, default 0), starting at the document root.
 */
export function findXmlElement(tree, pathSpec) {
  const parts = String(pathSpec)
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean);
  let node = tree;
  for (const part of parts) {
    const match = /^([^[\]]+)(?:\[(\d+)\])?$/.exec(part);
    if (!match) return null;
    const name = match[1];
    const index = match[2] === undefined ? 0 : Number(match[2]);
    const filtered = (node.children || []).filter((child) => child.name === name);
    node = filtered[index];
    if (!node) return null;
  }
  return node;
}

export function findXmlElementByName(tree, name) {
  let found = null;
  const walk = (node) => {
    if (found) return;
    if (node.name === name) {
      found = node;
      return;
    }
    for (const child of node.children || []) walk(child);
  };
  for (const child of tree.children || []) walk(child);
  return found;
}

function stable(value) {
  return JSON.stringify(value);
}

/**
 * Structural diff of two XML documents. Returns:
 * - changes: [{ path, kind: 'text'|'attr'|'structure', ... }]
 * - unchangedElements: number of elements identical in tag/attrs/text
 * - beforeElements / afterElements: element counts (excluding document root)
 * Path format: /root[0]/child[0]/...
 */
export function diffXmlTrees(beforeXml, afterXml) {
  const before = canonicalizeXml(beforeXml);
  const after = canonicalizeXml(afterXml);
  const changes = [];
  let unchangedElements = 0;
  let beforeElements = 0;
  let afterElements = 0;
  const countElements = (node, counter) => {
    for (const child of node.children || []) {
      counter.count += 1;
      countElements(child, counter);
    }
  };
  const bc = { count: 0 };
  const ac = { count: 0 };
  countElements(before, bc);
  countElements(after, ac);
  beforeElements = bc.count;
  afterElements = ac.count;

  const compareAttrs = (a, b, path) => {
    const keys = new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)]);
    let same = true;
    for (const key of [...keys].sort()) {
      if (a.attrs[key] !== b.attrs[key]) {
        same = false;
        changes.push({
          path: `${path}@${key}`,
          kind: 'attr',
          before: a.attrs[key] ?? null,
          after: b.attrs[key] ?? null,
        });
      }
    }
    return same;
  };

  const walk = (a, b, path) => {
    if (!a && !b) return;
    if (a && !b) {
      changes.push({ path, kind: 'structure', before: 'element', after: 'missing' });
      return;
    }
    if (!a && b) {
      changes.push({ path, kind: 'structure', before: 'missing', after: 'element' });
      return;
    }
    let identical = a.name === b.name;
    if (a.name !== b.name) {
      changes.push({ path, kind: 'tag', before: a.name, after: b.name });
      return;
    }
    const attrsSame = compareAttrs(a, b, path);
    if (!attrsSame) identical = false;

    if (a.children.length === 0 && b.children.length === 0) {
      if (a.text !== b.text) {
        identical = false;
        changes.push({ path, kind: 'text', before: a.text, after: b.text });
      }
    } else {
      if (a.children.length !== b.children.length) {
        identical = false;
        changes.push({
          path,
          kind: 'structure',
          before: `children:${a.children.length}`,
          after: `children:${b.children.length}`,
        });
      }
      const max = Math.max(a.children.length, b.children.length);
      for (let index = 0; index < max; index += 1) {
        const childA = a.children[index];
        const childB = b.children[index];
        const childName = (childA || childB).name;
        const childPath = `${path}/${childName}[${index}]`;
        if (!childA || !childB || childA.name !== childB.name) {
          identical = false;
          changes.push({
            path: childPath,
            kind: 'structure',
            before: childA ? childA.name : 'missing',
            after: childB ? childB.name : 'missing',
          });
          continue;
        }
        const beforeCount = changes.length;
        walk(childA, childB, childPath);
        if (changes.length !== beforeCount) identical = false;
      }
      if (a.text !== b.text) {
        identical = false;
        changes.push({ path: `${path}#text`, kind: 'text', before: a.text, after: b.text });
      }
    }
    if (identical && stable(a) === stable(b)) unchangedElements += 1;
  };

  const maxRoots = Math.max(before.children.length, after.children.length);
  for (let index = 0; index < maxRoots; index += 1) {
    const rootA = before.children[index];
    const rootB = after.children[index];
    const rootPath = `/${(rootA || rootB).name}[${index}]`;
    if (!rootA || !rootB || rootA.name !== rootB.name) {
      changes.push({
        path: rootPath,
        kind: 'structure',
        before: rootA ? rootA.name : 'missing',
        after: rootB ? rootB.name : 'missing',
      });
      continue;
    }
    walk(rootA, rootB, rootPath);
  }
  return { changes, unchangedElements, beforeElements, afterElements };
}

/** Keep only leaf value / attribute changes; useful for assertions and reports. */
export function changeValues(changes) {
  return changes.map((change) => ({
    path: change.path,
    kind: change.kind,
    before: change.before,
    after: change.after,
  }));
}

/**
 * Load a PDF in Node with PDF.js enableXfa:true (legacy build) and flatten the
 * rendered XFA control values/accessible names. Used as an extra independent
 * check that a downloaded copy re-opens with the edited values.
 */
export async function inspectXfaWithPdfjs(bytes) {
  const pdfjsEntry = path.join(
    WORKSPACE_ROOT,
    'node_modules',
    'pdfjs-dist',
    'legacy',
    'build',
    'pdf.mjs',
  );
  const { getDocument } = await import(pathToFileURL(pdfjsEntry).href);
  const consoleMessages = [];
  const originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  const capture = (level) => (...args) => {
    const text = args
      .map((arg) => (typeof arg === 'string' ? arg : arg instanceof Error ? arg.message : String(arg)))
      .join(' ');
    consoleMessages.push({ level, text });
  };
  console.log = capture('log');
  console.warn = capture('warn');
  console.error = capture('error');
  let loadingTask = null;
  let pdf = null;
  try {
    const standardFontsDir = path
      .join(WORKSPACE_ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts')
      .replace(/\\/g, '/');
    loadingTask = getDocument({
      data: new Uint8Array(bytes),
      enableXfa: true,
      verbosity: 1,
      useWorkerFetch: false,
      isEvalSupported: false,
      standardFontDataUrl: `${standardFontsDir}/`,
    });
    pdf = await loadingTask.promise;
    const controls = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      let tree = null;
      try {
        tree = await page.getXfa();
      } catch {
        tree = null;
      }
      const walk = (node, inheritedName) => {
        if (!node || typeof node !== 'object') return;
        const attrs = node.attributes || {};
        let fieldName = inheritedName;
        if (typeof attrs.xfaName === 'string' && attrs.xfaName.trim()) fieldName = attrs.xfaName.trim();
        if (node.name === 'input' || node.name === 'textarea' || node.name === 'select') {
          const label = attrs.ariaLabel || attrs['aria-label'] || '';
          const checked =
            attrs.checked === true ||
            attrs.checked === 'checked' ||
            attrs.checked === 'true' ||
            attrs.checked === 1;
          let value = attrs.value;
          if (value === undefined || value === null) value = attrs.textContent ?? '';
          controls.push({
            page: pageNumber,
            tag: node.name,
            type: attrs.type || '',
            fieldName: fieldName || '',
            dataId: attrs.dataId || '',
            label: String(label),
            value: String(value),
            checked: Boolean(checked),
          });
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) walk(child, fieldName);
        }
      };
      if (tree) walk(tree, '');
    }
    return {
      pageCount: pdf.numPages,
      controls,
      consoleMessages,
      warnings: consoleMessages.filter((m) => /warning:/i.test(m.text) || m.level === 'warn'),
      errors: consoleMessages.filter((m) => m.level === 'error' || /^error:/i.test(m.text)),
    };
  } finally {
    try {
      if (pdf) await pdf.destroy();
      else if (loadingTask) await loadingTask.destroy();
    } finally {
      console.log = originalConsole.log;
      console.warn = originalConsole.warn;
      console.error = originalConsole.error;
    }
  }
}
