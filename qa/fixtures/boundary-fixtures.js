/**
 * Boundary-limit fixtures for docs/script-limits.md (source of truth for the
 * frozen engine). Scripts are embedded as real AcroForm JavaScript actions and
 * Catalog /Names /JavaScript document scripts. Fixtures are generated
 * deterministically and do not import application code.
 */
import { PDFName, PDFString, rgb } from 'pdf-lib';
import {
  addTextField,
  attachScripts,
  createScriptedDocument,
  jsAction,
} from './scripted-fixtures.js';

function padTo(code, length) {
  if (code.length > length) {
    throw new Error(`Script prefix of ${code.length} chars exceeds target length ${length}`);
  }
  return code + ' '.repeat(length - code.length);
}

function attachDocumentScriptEntries(doc, entries) {
  const ctx = doc.context;
  const names = ctx.obj([]);
  for (const entry of entries) {
    if (entry.code.length === 0) throw new Error(`Empty document script ${entry.name}`);
    const ref = ctx.register(jsAction(doc, entry.code));
    names.push(PDFString.of(entry.name));
    names.push(ref);
  }
  const nameTree = ctx.obj({ Names: names });
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ JavaScript: nameTree }));
}

function addNotes(page, font, lines, startY = 170) {
  let y = startY;
  for (const line of lines) {
    page.drawText(line, { x: 48, y, size: 8.5, font, color: rgb(0.2, 0.22, 0.26) });
    y -= 13;
  }
}

async function buildBoundaryFixture(spec) {
  const { doc, font, fontBold, page } = await createScriptedDocument(
    spec.title,
    spec.subtitle || spec.title,
    spec.subtitle || spec.title,
    spec.footer || 'QA boundary fixture - docs/script-limits.md',
  );
  const form = doc.getForm();
  const total = spec.fields.length;
  for (let index = 0; index < total; index += 1) {
    const fieldSpec = spec.fields[index];
    const col = total > 6 ? index % 2 : 0;
    const row = total > 6 ? Math.floor(index / 2) : index;
    const x = col === 0 ? 48 : 318;
    const y = 620 - row * 62;
    const field = addTextField({
      doc,
      form,
      page,
      font,
      fontBold,
      name: fieldSpec.name,
      label: `${fieldSpec.name}${fieldSpec.labelSuffix ? ` ${fieldSpec.labelSuffix}` : ''}`,
      value: fieldSpec.value ?? 'probe',
      x,
      y,
      width: 246,
      height: 24,
    });
    const scripts = fieldSpec.scripts || {};
    if (Object.keys(scripts).length > 0) attachScripts(doc, field, scripts);
  }
  if (spec.docScripts && spec.docScripts.length > 0) {
    attachDocumentScriptEntries(doc, spec.docScripts);
  }
  if (spec.notes && spec.notes.length > 0) addNotes(page, font, spec.notes, 150);
  form.updateFieldAppearances(font);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// Script fragments (calibrated against docs/script-limits.md)
// ---------------------------------------------------------------------------

const whileSteps = (n) => `var i = 0; while (i < ${n}) { i = i + 1; }`;
const forSteps = (n) => `for (var i = 0; i < ${n}; i++) {}`;

const SCRIPT_65536 = padTo('event.value = "len-ok";', 65536);
const SCRIPT_65537 = padTo('event.value = "len-over-ran";', 65537);
const DOC_65536_OK = padTo('function docLenOk(){ return "doc-len-ok"; }', 65536);
const DOC_65537_OVER = padTo('function docLenOver(){ return "doc-len-over"; }', 65537);

const DOC_TOTAL = [1, 2, 3, 4].map((i) => ({
  name: `docTotal0${i}`,
  code: padTo(`function qaTotal${i}(){ return "${i}"; }`, 65536),
}));
const DOC_TOTAL_FIFTH = { name: 'docTotal05', code: 'function qaTotal5(){ return "5"; }' };

const DOC_COUNT = (count) =>
  Array.from({ length: count }, (_, idx) => {
    const i = idx + 1;
    return {
      name: `docCount${String(i).padStart(2, '0')}`,
      code: i === 1 ? 'var qaDocCount = 1;' : 'qaDocCount = qaDocCount + 1;',
    };
  });

const alerts = (prefix, count, messagePrefix) =>
  Array.from({ length: count }, (_, i) => `app.alert("${prefix}${String(i + 1).padStart(2, '0')}");`).join('');

const SLOW_REGEX_SETUP = (n, loops) =>
  `var s = "a".repeat(${n}) + "!"; var r = /^(a+)+$/; for (var i = 0; i < ${loops}; i++) { r.test(s); }`;

const STALE_SCRIPT = `var v = String(event.value);
if (v == "slow") {
  var s = "a".repeat(25) + "!";
  var r = /^(a+)+$/;
  for (var i = 0; i < 3; i++) { r.test(s); }
  app.alert("STALE_ALERT");
  event.value = "STALE_RESULT";
} else {
  event.value = "FRESH:" + v;
}`;

function pairFields(prefix, okCode, overCode, okValue = 'ok') {
  return [
    { name: `${prefix}Ok`, value: 'probe', scripts: { V: okCode } },
    { name: `${prefix}Over`, value: 'probe', scripts: { V: overCode } },
  ];
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

export const BOUNDARY_BUILDERS = {
  'boundary-steps-actions.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - per-action step cap (100000)',
      subtitle: 'while N=11110 allowed / 11111 over; for N=19998 allowed / 19999 over',
      fields: [
        { name: 'whileOk', value: 'probe', scripts: { V: whileSteps(11110) } },
        { name: 'whileOver', value: 'probe', scripts: { V: whileSteps(11111) } },
        { name: 'forOk', value: 'probe', scripts: { V: forSteps(19998) } },
        { name: 'forOver', value: 'probe', scripts: { V: forSteps(19999) } },
        // Sync marker: worker actions are serialized, so SYNC proves earlier actions completed.
        { name: 'syncField', value: 'probe', scripts: { V: 'event.value = "SYNC";' } },
      ],
      notes: ['Measured step costs: while 6+9N; for 6+5N.'],
    }),

  'boundary-doc-steps-ok.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - document script steps 11110 allowed',
      subtitle: 'Document script: function declaration + while loop N=11110',
      fields: [{ name: 'docStepField', value: 'probe', scripts: { V: 'event.value = docStepOk();' } }],
      docScripts: [
        {
          name: 'docStepsOk',
          code: `function docStepOk(){ return "doc-step-ok"; }\n${whileSteps(11110)}`,
        },
      ],
      notes: ['Document script defines docStepOk() and runs while N=11110; field calls docStepOk().'],
    }),

  'boundary-doc-steps-over.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - document script steps 11111 over',
      subtitle: 'Document script: function declaration + while loop N=11111 (limit warning)',
      fields: [{ name: 'docStepField', value: 'probe', scripts: { V: 'event.value = docStepOver();' } }],
      docScripts: [
        {
          name: 'docStepsOver',
          code: `function docStepOver(){ return "doc-step-over"; }\n${whileSteps(11111)}`,
        },
      ],
      notes: ['Document script exceeds 100000 steps; it is rolled back with a limit warning.'],
    }),

  'boundary-script-length.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - action script length 65536 allowed / 65537 over',
      fields: [
        { name: 'lenOk', value: 'probe', scripts: { V: SCRIPT_65536 } },
        { name: 'lenOver', value: 'probe', scripts: { V: SCRIPT_65537 } },
      ],
      notes: ['Action scripts are exactly 65,536 and 65,537 UTF-16 code units.'],
    }),

  'boundary-doc-length-ok.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - document script length 65536 allowed',
      fields: [{ name: 'docLenField', value: 'probe', scripts: { V: 'event.value = docLenOk();' } }],
      docScripts: [{ name: 'docLenOk', code: DOC_65536_OK }],
      notes: ['Document script is exactly 65,536 characters and defines docLenOk().'],
    }),

  'boundary-doc-length-over.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - document script length 65537 skipped',
      fields: [{ name: 'docLenField', value: 'probe', scripts: { V: 'event.value = "plain";' } }],
      docScripts: [{ name: 'docLenOver', code: DOC_65537_OVER }],
      notes: ['Document script is 65,537 characters and is skipped with a limit warning.'],
    }),

  'boundary-doc-total-ok.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - total document script size 262144 allowed',
      fields: [
        {
          name: 'totalField',
          value: 'probe',
          scripts: { V: 'event.value = qaTotal1()+qaTotal2()+qaTotal3()+qaTotal4();' },
        },
      ],
      docScripts: DOC_TOTAL,
      notes: ['Four document scripts of 65,536 characters = 262,144 total.'],
    }),

  'boundary-doc-total-over.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - total document script size exceeded by a fifth script',
      fields: [
        {
          name: 'totalField',
          value: 'probe',
          scripts: { V: 'event.value = qaTotal1()+qaTotal2()+qaTotal3()+qaTotal4();' },
        },
        { name: 'fifthField', value: 'probe', scripts: { V: 'event.value = qaTotal5();' } },
      ],
      docScripts: [...DOC_TOTAL, DOC_TOTAL_FIFTH],
      notes: ['Fifth script is skipped because total would exceed 262,144 characters.'],
    }),

  'boundary-doc-count-ok.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - 64 document scripts allowed',
      fields: [{ name: 'countField', value: 'probe', scripts: { V: 'event.value = String(qaDocCount);' } }],
      docScripts: DOC_COUNT(64),
      notes: ['64 non-empty document scripts each increment qaDocCount once.'],
    }),

  'boundary-doc-count-over.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - 65th document script skipped',
      fields: [{ name: 'countField', value: 'probe', scripts: { V: 'event.value = String(qaDocCount);' } }],
      docScripts: DOC_COUNT(65),
      notes: ['Only the first 64 document scripts run; the 65th is skipped with a warning.'],
    }),

  'boundary-call-depth.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - call depth 64: rec(63) allowed / rec(64) over',
      fields: [
        { name: 'depthOk', value: 'probe', scripts: { V: 'event.value = String(rec(63));' } },
        { name: 'depthOver', value: 'probe', scripts: { V: 'event.value = String(rec(64));' } },
      ],
      docScripts: [
        {
          name: 'recursion',
          code: 'function rec(n){ if (n <= 0) return 0; return rec(n-1)+1; }',
        },
      ],
      notes: ['rec(63) uses 64 active calls; rec(64) needs 65 and hits the limit.'],
    }),

  'boundary-string-length.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - string length 100000 ok / 100001 limit',
      fields: [
        {
          name: 'strOk',
          value: 'probe',
          scripts: { V: 'var s = "x".repeat(100000); event.value = String(s.length);' },
        },
        {
          name: 'strOver',
          value: 'probe',
          scripts: { V: 'var s = "x".repeat(100000); s = s + "y"; event.value = "unexpected";' },
        },
      ],
    }),

  'boundary-array-limits.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - array length 1000 ok / 1001 limit',
      subtitle: 'literal, new Array, push, concat, split and index assignment',
      fields: [
        ...pairFields(
          'literal',
          `var a = [${Array(1000).fill('0').join(',')}]; event.value = String(a.length);`,
          `var a = [${Array(1001).fill('0').join(',')}]; event.value = "unexpected";`,
        ),
        ...pairFields(
          'newArray',
          'var a = new Array(1000); event.value = String(a.length);',
          'var a = new Array(1001); event.value = "unexpected";',
        ),
        ...pairFields(
          'push',
          'var a = new Array(999); a.push(1); event.value = String(a.length);',
          'var a = new Array(1000); a.push(1); event.value = "unexpected";',
        ),
        ...pairFields(
          'concat',
          'var a = new Array(1000); var b = a.concat([]); event.value = String(b.length);',
          'var a = new Array(1000); var b = a.concat([1]); event.value = "unexpected";',
        ),
        ...pairFields(
          'split',
          'var a = "x".repeat(999).split("x"); event.value = String(a.length);',
          'var a = "x".repeat(1000).split("x"); event.value = "unexpected";',
        ),
        ...pairFields(
          'index',
          'var a = []; a[999] = 1; event.value = String(a.length);',
          'var a = []; a[1000] = 1; event.value = "unexpected";',
        ),
      ],
    }),

  'boundary-alerts.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - field alerts 20 ok / 21 limit',
      fields: [
        {
          name: 'alertsOk',
          value: 'probe',
          scripts: { V: `${alerts('FIELD_OK_', 20)}event.value = "alerts-ok";` },
        },
        {
          name: 'alertsOver',
          value: 'probe',
          scripts: { V: `${alerts('FIELD_OVER_', 21)}event.value = "unexpected";` },
        },
      ],
      notes: ['alertsOver raises 20 + 1 alerts; its pending alerts and result are discarded.'],
    }),

  'boundary-doc-alerts-ok.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - document script alerts 20 ok',
      fields: [{ name: 'docAlertField', value: 'probe', scripts: { V: 'event.value = docAlertOk();' } }],
      docScripts: [
        {
          name: 'docAlertsOk',
          code: `${alerts('DOC_OK_', 20)}function docAlertOk(){ return "doc-alert-ok"; }`,
        },
      ],
      notes: ['Document script raises 20 alerts and defines docAlertOk().'],
    }),

  'boundary-doc-alerts-over.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - document script alerts 20 + 1 limit with rollback',
      fields: [
        { name: 'plainField', value: 'probe', scripts: { V: 'event.value = "after-doc-alert-limit";' } },
        { name: 'callField', value: 'probe', scripts: { V: 'event.value = docAlertOver();' } },
      ],
      docScripts: [
        {
          name: 'docAlertsOver',
          code: `${alerts('DOC_OVER_', 21)}function docAlertOver(){ return "doc-alert-over"; }`,
        },
      ],
      notes: ['21st alert aborts the document script; first 20 alerts remain reported; docAlertOver() is rolled back.'],
    }),

  'boundary-ast-nodes.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - AST nodes 20000 allowed / 20001 limit',
      fields: [
        // 1 Program + 9999 * (ExpressionStatement + Literal) + 1 Empty = 20000
        { name: 'astOk', value: 'probe', scripts: { V: `${'0;'.repeat(9999)};` } },
        // 1 Program + 10000 * (ExpressionStatement + Literal) = 20001
        { name: 'astOver', value: 'probe', scripts: { V: '0;'.repeat(10000) } },
        { name: 'syncField', value: 'probe', scripts: { V: 'event.value = "SYNC";' } },
      ],
    }),

  'boundary-parse-depth.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - parse nesting depth 100 ok / 101 limit',
      subtitle: 'parentheses, array literals and deeply nested blocks (RangeError -> limit)',
      fields: [
        {
          name: 'parenOk',
          value: 'probe',
          scripts: { V: `event.value = String(${'('.repeat(100)}1${')'.repeat(100)});` },
        },
        {
          name: 'parenOver',
          value: 'probe',
          scripts: { V: `event.value = String(${'('.repeat(101)}1${')'.repeat(101)});` },
        },
        {
          name: 'arrayOk',
          value: 'probe',
          scripts: { V: `var a = ${'['.repeat(100)}1${']'.repeat(100)}; event.value = String(a.length);` },
        },
        {
          name: 'arrayOver',
          value: 'probe',
          scripts: { V: `var a = ${'['.repeat(101)}1${']'.repeat(101)}; event.value = String(a.length);` },
        },
        {
          name: 'deepBlocks',
          value: 'probe',
          scripts: { V: `${'{'.repeat(15000)}${'}'.repeat(15000)}` },
        },
      ],
    }),

  'boundary-timeout-action.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - wall-clock action timeout 1000 ms (worker terminated)',
      fields: [
        {
          name: 'slowAction',
          value: 'probe',
          scripts: { V: `${SLOW_REGEX_SETUP(26, 10)}event.value = "done";` },
        },
        { name: 'afterTimeout', value: 'probe', scripts: { V: 'event.value = "fresh-worker-ok";' } },
      ],
      notes: ['slowAction blocks in a static regex test far beyond 1000 ms; next action uses a fresh worker.'],
    }),

  'boundary-timeout-init.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - wall-clock initialization timeout 1000 ms (worker terminated)',
      fields: [{ name: 'afterInit', value: 'probe', scripts: { V: 'event.value = "plain";' } }],
      docScripts: [{ name: 'docInitSlow', code: `${SLOW_REGEX_SETUP(26, 10)}function docInitSlowFn(){ return "never"; }` }],
      notes: ['Document script blocks beyond 1000 ms during init; app opens with timeout warning.'],
    }),

  'boundary-stale.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - stale worker reply discarded on rapid edit',
      fields: [{ name: 'staleField', value: 'probe', scripts: { V: STALE_SCRIPT } }],
      notes: ['slow path (~600 ms) alerts and sets STALE_RESULT; fresh path immediately sets FRESH:<value>.'],
    }),

  'boundary-isolation.pdf': () =>
    buildBoundaryFixture({
      title: 'Boundary - isolation: eval, Function and dynamic RegExp rejected',
      fields: [
        { name: 'evalProbe', value: 'probe', scripts: { V: 'eval("event.value = \'EVAL_RAN\'");' } },
        {
          name: 'functionProbe',
          value: 'probe',
          scripts: { V: 'var f = Function("return \'FUNCTION_RAN\'"); event.value = f();' },
        },
        {
          name: 'regexProbe',
          value: 'probe',
          scripts: { V: 'var r = new RegExp("a+"); event.value = r.test("aaa");' },
        },
      ],
      notes: ['All three are unsupported warnings; fields stay accepted unverified and editable.'],
    }),
};

const fieldManifest = (names, scriptKey = 'V') =>
  Object.fromEntries(names.map((name) => [name, { initial: 'probe', scripts: { [scriptKey]: 'boundary script' } }]));

export const BOUNDARY_FIXTURE_MANIFEST = {
  'boundary-steps-actions.pdf': { title: 'Per-action step limit', pages: 1, fields: fieldManifest(['whileOk', 'whileOver', 'forOk', 'forOver', 'syncField']) },
  'boundary-doc-steps-ok.pdf': { title: 'Document script step limit allowed', pages: 1, fields: fieldManifest(['docStepField']) },
  'boundary-doc-steps-over.pdf': { title: 'Document script step limit over', pages: 1, fields: fieldManifest(['docStepField']) },
  'boundary-script-length.pdf': { title: 'Action script length', pages: 1, fields: fieldManifest(['lenOk', 'lenOver']) },
  'boundary-doc-length-ok.pdf': { title: 'Document script length allowed', pages: 1, fields: fieldManifest(['docLenField']) },
  'boundary-doc-length-over.pdf': { title: 'Document script length over', pages: 1, fields: fieldManifest(['docLenField']) },
  'boundary-doc-total-ok.pdf': { title: 'Document script total allowed', pages: 1, fields: fieldManifest(['totalField']) },
  'boundary-doc-total-over.pdf': { title: 'Document script total over', pages: 1, fields: fieldManifest(['totalField', 'fifthField']) },
  'boundary-doc-count-ok.pdf': { title: 'Document script count allowed', pages: 1, fields: fieldManifest(['countField']) },
  'boundary-doc-count-over.pdf': { title: 'Document script count over', pages: 1, fields: fieldManifest(['countField']) },
  'boundary-call-depth.pdf': { title: 'Call depth', pages: 1, fields: fieldManifest(['depthOk', 'depthOver']) },
  'boundary-string-length.pdf': { title: 'String length', pages: 1, fields: fieldManifest(['strOk', 'strOver']) },
  'boundary-array-limits.pdf': {
    title: 'Array length limits',
    pages: 1,
    fields: fieldManifest([
      'literalOk', 'literalOver', 'newArrayOk', 'newArrayOver', 'pushOk', 'pushOver',
      'concatOk', 'concatOver', 'splitOk', 'splitOver', 'indexOk', 'indexOver',
    ]),
  },
  'boundary-alerts.pdf': { title: 'Field alert limit', pages: 1, fields: fieldManifest(['alertsOk', 'alertsOver']) },
  'boundary-doc-alerts-ok.pdf': { title: 'Document script alerts allowed', pages: 1, fields: fieldManifest(['docAlertField']) },
  'boundary-doc-alerts-over.pdf': { title: 'Document script alerts over with rollback', pages: 1, fields: fieldManifest(['plainField', 'callField']) },
  'boundary-ast-nodes.pdf': { title: 'AST node limit', pages: 1, fields: fieldManifest(['astOk', 'astOver', 'syncField']) },
  'boundary-parse-depth.pdf': {
    title: 'Parse depth limit',
    pages: 1,
    fields: fieldManifest(['parenOk', 'parenOver', 'arrayOk', 'arrayOver', 'deepBlocks']),
  },
  'boundary-timeout-action.pdf': { title: 'Wall-clock action timeout', pages: 1, fields: fieldManifest(['slowAction', 'afterTimeout']) },
  'boundary-timeout-init.pdf': { title: 'Wall-clock init timeout', pages: 1, fields: fieldManifest(['afterInit']) },
  'boundary-stale.pdf': { title: 'Stale reply discard', pages: 1, fields: fieldManifest(['staleField']) },
  'boundary-isolation.pdf': { title: 'Isolation probes', pages: 1, fields: fieldManifest(['evalProbe', 'functionProbe', 'regexProbe']) },
};
