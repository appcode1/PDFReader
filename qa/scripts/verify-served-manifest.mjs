#!/usr/bin/env node
/**
 * Verify every file of a served build against a SHA-256 manifest and write a
 * before/after evidence listing. Usage:
 *   node scripts/verify-served-manifest.mjs <baseUrl> <manifestPath> <outFile>
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const [baseUrlArg, manifestPath, outFile] = process.argv.slice(2);
if (!baseUrlArg || !manifestPath || !outFile) {
  console.error('Usage: node scripts/verify-served-manifest.mjs <baseUrl> <manifestPath> <outFile>');
  process.exit(2);
}
const baseUrl = baseUrlArg.endsWith('/') ? baseUrlArg : `${baseUrlArg}/`;
const manifest = readFileSync(manifestPath, 'utf8')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

const results = [];
let ok = 0;
let bad = 0;
for (const line of manifest) {
  const match = /^([0-9a-f]{64})\s+(.+)$/i.exec(line);
  if (!match) {
    results.push(`MALFORMED ${line}`);
    bad += 1;
    continue;
  }
  const expected = match[1].toLowerCase();
  const rel = match[2].trim();
  const url = new URL(rel, baseUrl).href;
  try {
    const response = await fetch(url);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (!response.ok || actual !== expected) {
      bad += 1;
      results.push(`MISMATCH ${rel} status=${response.status} bytes=${bytes.length} expected=${expected} actual=${actual}`);
    } else {
      ok += 1;
      results.push(`OK ${rel} bytes=${bytes.length} sha256=${actual}`);
    }
  } catch (error) {
    bad += 1;
    results.push(`ERROR ${rel} ${error?.message || error}`);
  }
}
const summary = `baseUrl=${baseUrl}\nfiles=${manifest.length} ok=${ok} bad=${bad}\n`;
mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
writeFileSync(outFile, `${summary}${results.join('\n')}\n`, 'utf8');
console.log(summary.trim());
if (bad > 0) process.exit(1);
