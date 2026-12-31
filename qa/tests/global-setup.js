import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QA_ROOT = path.resolve(__dirname, '..');
const GENERATED_DIR = path.join(QA_ROOT, 'fixtures', 'generated');
const GENERATOR = path.join(QA_ROOT, 'fixtures', 'generate.js');
const REQUIRED = [
  'qa-form-fixture.pdf',
  'invalid-text.pdf',
  'scripted-calculations.pdf',
  'scripted-validation.pdf',
  'scripted-forbidden.pdf',
  'scripted-timeout.pdf',
  'scripted-errors.pdf',
  'boundary-steps-actions.pdf',
  'boundary-doc-steps-ok.pdf',
  'boundary-doc-steps-over.pdf',
  'boundary-script-length.pdf',
  'boundary-doc-length-ok.pdf',
  'boundary-doc-length-over.pdf',
  'boundary-doc-total-ok.pdf',
  'boundary-doc-total-over.pdf',
  'boundary-doc-count-ok.pdf',
  'boundary-doc-count-over.pdf',
  'boundary-call-depth.pdf',
  'boundary-string-length.pdf',
  'boundary-array-limits.pdf',
  'boundary-alerts.pdf',
  'boundary-doc-alerts-ok.pdf',
  'boundary-doc-alerts-over.pdf',
  'boundary-ast-nodes.pdf',
  'boundary-parse-depth.pdf',
  'boundary-timeout-action.pdf',
  'boundary-timeout-init.pdf',
  'boundary-stale.pdf',
  'boundary-isolation.pdf',
  'xfa-dynamic.pdf',
  'xfa-hybrid.pdf',
  'xfa-external-refs.pdf',
  'xfa-placeholder-only.pdf',
  'xfa-missing-template.pdf',
  'expected.json',
];

/**
 * `npm test` regenerates all fixtures before invoking Playwright. When
 * Playwright is invoked directly, generate any missing fixtures once so the
 * suite is self-sufficient.
 */
export default function globalSetup() {
  const missing = REQUIRED.filter((name) => !existsSync(path.join(GENERATED_DIR, name)));
  if (missing.length === 0) return;
  execFileSync(process.execPath, [GENERATOR], {
    cwd: QA_ROOT,
    stdio: 'inherit',
  });
}
