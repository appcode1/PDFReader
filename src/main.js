/* PDFReader — UI controller (owned by John-dev).
 *
 * Talks to the PDF engine only through this contract from ./pdf.js:
 *   const pdf = await openPdf(bytes, container, onChange)
 *   pdf = { pageCount, currentPage, render(scale, pageNumber?), goToPage(n), save(), destroy(),
 *           xfa: { kind: 'none'|'dynamic'|'hybrid', supported, canSave, message?,
 *                  saveDisabledReason?, divergenceWarnings? } }
 *
 * Single-page model: after each awaited render()/goToPage() the container holds
 * exactly one .pdf-page[data-page-number] with the active canvas + annotation
 * layer (or XFA layer). No other pages exist in the DOM or accessibility tree.
 *
 * onChange(info) may receive:
 *   { dirty, errors: [{ field, message }], warnings: [string], messages: [string], page?,
 *     pageCount?, canSave?, saveDisabledReason?, xfa? }
 *   - `field` is null for document-level errors; missing keys are tolerated.
 *   - errors block saving, warnings are non-blocking notices, messages are
 *     plain-text script messages (app.alert / custom handlers).
 *   - xfa / canSave / saveDisabledReason drive the AcroForm-view label, hybrid
 *     divergence warnings and Save gating (Save is enabled only when canSave).
 * save() validates before serializing: it rejects with an Error (readable
 * message plus optional `.issues` array) and otherwise resolves to Uint8Array.
 *
 * This file never edits a PDF and never changes a field's value: rejected
 * input stays visible and editable in the PDF widget.
 */

import 'pdfjs-dist/web/pdf_viewer.css';
import { openPdf } from './pdf.js';

const MIN_SCALE = 0.5;
const MAX_SCALE = 4;
const ZOOM_FACTOR = 1.25;
const PDF_NAME = /\.pdf$/i;
const FIELD_BUBBLE_CLASS = 'field-inline-error';
const BASE_SAVE_TITLE = 'Download a filled copy of this PDF (Ctrl+S)';
const IDLE_STATUS = 'Ready';

/* ---------- Element references ---------- */

const $ = (id) => document.getElementById(id);

const app = $('app');
const docName = $('docName');
const dirtyBadge = $('dirtyBadge');
const viewModeBadge = $('viewModeBadge');

const openBtn = $('openBtn');
const emptyOpenBtn = $('emptyOpenBtn');
const prevBtn = $('prevBtn');
const nextBtn = $('nextBtn');
const pageForm = $('pageForm');
const pageInput = $('pageInput');
const pageTotal = $('pageTotal');
const goBtn = $('goBtn');
const pageError = $('pageError');
const zoomOutBtn = $('zoomOutBtn');
const zoomInBtn = $('zoomInBtn');
const zoomLevel = $('zoomLevel');
const fitBtn = $('fitBtn');
const saveBtn = $('saveBtn');
const saveBtnLabel = $('saveBtnLabel');
const saveDisabledReasonEl = $('saveDisabledReason');
const printBtn = $('printBtn');
const printBtnLabel = $('printBtnLabel');

const alertRegion = $('alertRegion');
const errorMessage = $('errorMessage');
const feedbackRegion = $('feedbackRegion');
const warningPanel = $('warningPanel');
const warningList = $('warningList');
const messagePanel = $('messagePanel');
const messageList = $('messageList');
const dismissScriptBtn = $('dismissScriptBtn');

const viewerRegion = $('viewerRegion');
const emptyState = $('emptyState');
const viewer = $('viewer');
const loadingOverlay = $('loadingOverlay');
const loadingText = $('loadingText');
const dropOverlay = $('dropOverlay');
const statusText = $('statusText');
const srStatus = $('srStatus');
const fileInput = $('fileInput');
const unsavedDialog = $('unsavedDialog');
const saveNameDialog = $('saveNameDialog');
const saveNameForm = $('saveNameForm');
const saveNameInput = $('saveNameInput');
const saveNameError = $('saveNameError');
const cancelSaveNameBtn = $('cancelSaveNameBtn');
const saveNameTitle = $('saveNameTitle');
const saveNameDesc = $('saveNameDesc');
const confirmSaveNameBtn = $('confirmSaveNameBtn');

/* ---------- State ---------- */

const state = {
  session: null,
  container: null,
  token: null,
  fileName: '',
  pageCount: 0,
  page: 1,
  scale: 1,
  renderedScale: 1,
  baseSize: null,
  dirty: false,
  opening: false,
  saving: false,
  printing: false,
  rendering: false,
  // Validation / script feedback (driven by onChange info and save() rejections)
  engineReportsDirty: false,
  liveErrors: [],
  saveIssues: [],
  warnings: [],
  messages: [],
  alert: null, // { kind, title, message, actionLabel, onAction }
  errorSig: null,
  warningSig: null,
  messageSig: null,
  scriptDismissedSig: null,
  // XFA status + overall save capability, from session.xfa and onChange info.
  xfa: { kind: 'none', supported: true, canSave: true, message: '', saveDisabledReason: '', divergenceWarnings: [] },
  fieldPages: new Map(), // field name -> page number where it has been seen
};

let openSeq = 0;
let renderSeq = 0;
let pendingFile = null;
let preferredCopyName = '';
let preferredPrintName = '';
let saveDialogMode = 'copy';
let dragDepth = 0;
let announceTimer = 0;
let pageErrorTimer = 0;
let goToSeq = 0;

const markedFields = new Map();

/* ---------- Small helpers ---------- */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const isReady = () => Boolean(state.session) && state.pageCount > 0;
const zoomText = () => `${Math.round(state.scale * 100)}%`;

function pageElements() {
  if (!state.container) return [];
  return Array.from(state.container.querySelectorAll('.pdf-page[data-page-number]'));
}

function currentPageElement() {
  const els = pageElements();
  if (!els.length) return null;
  return els.find((el) => Number(el.dataset.pageNumber) === state.page) || els[0];
}

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, button, a[href], [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="spinbutton"]',
    ),
  );
}

function announce(message) {
  window.clearTimeout(announceTimer);
  srStatus.textContent = '';
  announceTimer = window.setTimeout(() => {
    srStatus.textContent = message;
  }, 40);
}

function setStatus(message) {
  statusText.textContent = message;
}

function updateBusyAttribute() {
  if (state.opening || state.saving || state.printing || state.rendering) {
    viewerRegion.setAttribute('aria-busy', 'true');
  } else {
    viewerRegion.removeAttribute('aria-busy');
  }
}

function friendlyError(error, fallback = 'An unexpected error occurred.') {
  if (!error) return fallback;
  const raw = (typeof error === 'string' ? error : String(error.message || '')).trim();
  const name = typeof error === 'object' && error ? String(error.name || '') : '';
  const combined = `${name} ${raw}`;

  if (raw) return raw;
  if (name === 'PasswordException' || /password/i.test(combined)) {
    return 'This PDF is password-protected or encrypted. Encrypted files are not supported.';
  }
  if (name === 'InvalidPDFException' || /invalid pdf/i.test(combined)) {
    return 'This file is not a valid PDF, or it is damaged and cannot be read.';
  }
  if (name === 'MissingPDFException') {
    return 'The PDF data is missing or incomplete.';
  }
  return fallback;
}

/* ---------- Page entry message (transient, non-persistent) ---------- */

function hidePageError() {
  window.clearTimeout(pageErrorTimer);
  pageError.hidden = true;
  pageError.textContent = '';
}

function showPageError(message) {
  window.clearTimeout(pageErrorTimer);
  pageError.textContent = message;
  pageError.hidden = false;
  pageErrorTimer = window.setTimeout(() => {
    pageError.hidden = true;
    pageError.textContent = '';
  }, 6000);
  announce(message);
}

/* ---------- Normalization of engine-provided feedback ---------- */

function normalizeIssueList(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const item of input) {
    let field = null;
    let message = '';
    if (typeof item === 'string') {
      message = item.trim();
    } else if (item && typeof item === 'object') {
      const rawField = item.field ?? item.fieldName ?? item.name ?? null;
      if (typeof rawField === 'string' && rawField.trim()) field = rawField.trim();
      else if (typeof rawField === 'number') field = String(rawField);
      const rawMessage = item.message ?? item.msg ?? item.reason ?? item.detail ?? '';
      message = typeof rawMessage === 'string' ? rawMessage.trim() : String(rawMessage ?? '').trim();
    }
    if (!field && !message) continue;
    const key = `${field ?? ''}\u0000${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ field, message: message || 'This value is not accepted.' });
  }
  return out;
}

function normalizeStringList(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const item of input) {
    let text = '';
    if (typeof item === 'string') text = item.trim();
    else if (typeof item === 'number') text = String(item);
    else if (item && typeof item === 'object') {
      const raw = item.message ?? item.text ?? item.msg ?? '';
      text = typeof raw === 'string' ? raw.trim() : '';
    }
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function activeIssues() {
  return state.saveIssues.length ? state.saveIssues : state.liveErrors;
}

/* ---------- XFA status + save gating ---------- */

/** Normalise an engine XFA status object into the full shape used by the UI. */
function readXfa(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const kind = src.kind === 'dynamic' || src.kind === 'hybrid' || src.kind === 'none' ? src.kind : 'none';
  return {
    kind,
    supported: typeof src.supported === 'boolean' ? src.supported : true,
    canSave: typeof src.canSave === 'boolean' ? src.canSave : true,
    message: typeof src.message === 'string' ? src.message.trim() : '',
    saveDisabledReason: typeof src.saveDisabledReason === 'string' ? src.saveDisabledReason.trim() : '',
    divergenceWarnings: normalizeStringList(src.divergenceWarnings),
  };
}

/** Read session.xfa plus top-level canSave / saveDisabledReason aliases (info? tolerates older sessions). */
function readSessionXfa(session) {
  let raw = null;
  let topCanSave;
  let topReason = '';
  try {
    raw = session && session.xfa;
  } catch {
    raw = null;
  }
  try {
    if (session && typeof session.canSave === 'boolean') topCanSave = session.canSave;
  } catch {
    topCanSave = undefined;
  }
  try {
    if (session && typeof session.saveDisabledReason === 'string' && session.saveDisabledReason.trim()) {
      topReason = session.saveDisabledReason.trim();
    } else if (session && typeof session.saveBlockedReason === 'string' && session.saveBlockedReason.trim()) {
      topReason = session.saveBlockedReason.trim();
    }
  } catch {
    topReason = '';
  }
  const xfa = readXfa(raw);
  // xfa.canSave and the top-level alias both describe overall save capability.
  if (xfa.canSave && topCanSave === false) xfa.canSave = false;
  if (!xfa.saveDisabledReason && topReason) xfa.saveDisabledReason = topReason;
  return xfa;
}

function effectiveCanSave() {
  return Boolean(state.session) && state.xfa.canSave !== false;
}

/** Remove retry advice that must not be shown for a permanent limitation. */
function stripRetryAdvice(text) {
  let out = String(text || '');
  out = out.replace(/\s*[;.,]?\s*Your edits are still here\s*[;.,]?\s*(?:please\s+)?try (?:save|saving) again\.?/gi, '');
  out = out.replace(/\s*[;.,]?\s*(?:please\s+)?try (?:save|saving) again\.?/gi, '');
  out = out.replace(/\s*[;.,]?\s*Your edits are still here\.?\s*$/gi, '');
  return out.replace(/\s+/g, ' ').replace(/\s+([.!?])/g, '$1').trim();
}

function isPermanentXfaSaveFailure(err, detail) {
  if (!state.session || state.xfa.kind === 'none') return false;
  const text = `${detail || ''} ${(err && err.message) || ''}`;
  return /datasets|xfa data|verified|verification|persisted safely|could not be mapped|unmapped/i.test(text);
}

function saveDisabledReason() {
  if (effectiveCanSave()) return '';
  let reason = state.xfa.saveDisabledReason || state.xfa.message || '';
  if (!reason && state.xfa.kind !== 'none') {
    reason = 'Saving is disabled for this XFA document because edits cannot be persisted reliably after reopening.';
  }
  if (!reason) reason = 'Saving is disabled for this document.';
  return stripRetryAdvice(reason) || 'Saving is disabled for this document.';
}

/** One sentence that always contains "Saving is disabled" plus the full reason. */
function saveDisabledNoticeText(reason) {
  const text = String(reason || '').trim() || 'Saving is disabled for this document.';
  return /\bsaving is disabled\b/i.test(text) ? text : `Saving is disabled: ${text}`;
}

function dirtyStatusText() {
  const view = hybridXfa() ? ' · AcroForm view' : '';
  if (effectiveCanSave()) return `Unsaved edits — choose “Save copy” to download a filled PDF.${view}`;
  return `Unsaved edits — ${saveDisabledNoticeText(saveDisabledReason())}${view}`;
}

/** Called when Ctrl+S / Cmd+S is pressed while Save is disabled: no-op plus reason. */
function notifySaveDisabled() {
  const view = hybridXfa() ? ' · AcroForm view' : '';
  const message = state.dirty
    ? dirtyStatusText()
    : `${saveDisabledNoticeText(saveDisabledReason())}${view}`;
  setStatus(message);
  announce(message);
  // Bring the non-blocking notice (with the full reason) back if it was dismissed.
  state.scriptDismissedSig = null;
  applyFeedback();
}

function saveStateSuffix() {
  return effectiveCanSave() ? '' : ' · Saving disabled';
}

function hybridXfa() {
  return Boolean(state.session) && state.xfa.kind === 'hybrid';
}

function pageStatusText() {
  const view = hybridXfa() ? ' · AcroForm view' : '';
  return `Page ${state.page} of ${state.pageCount} · ${zoomText()}${view}${saveStateSuffix()}`;
}

function updateXfaChrome() {
  viewModeBadge.hidden = !(isReady() && state.xfa.kind === 'hybrid');
}

function activeWarnings() {
  const list = [];
  const reason = saveDisabledReason();
  // Make the save-disabled notice self-explanatory ("Saving is disabled: …")
  // even when the engine's reason text only says "blocked" (e.g. signatures).
  const reasonNotice = reason ? saveDisabledNoticeText(reason) : '';
  if (reasonNotice) list.push(reasonNotice);
  if (state.xfa.kind === 'hybrid') {
    const divergence = state.xfa.divergenceWarnings.filter(Boolean);
    const hasViewLabel = divergence.some((w) => /acroform\s+view/i.test(w));
    const hasDivergence = divergence.some((w) => /diverg/i.test(w));
    if (!hasViewLabel || !hasDivergence) {
      const notes = [];
      if (!hasViewLabel) notes.push('Shown in AcroForm view.');
      if (!hasDivergence) notes.push('XFA datasets may diverge from the AcroForm field values when the copy is saved.');
      list.push(notes.join(' '));
    }
    for (const warning of divergence) {
      if (!list.includes(warning)) list.push(warning);
    }
  }
  for (const warning of state.warnings) {
    // The engine may repeat the save-disabled reason in info.warnings; the
    // prefixed reasonNotice above already represents it.
    if (reason && warning === reason && !list.includes(warning)) continue;
    if (!list.includes(warning)) list.push(warning);
  }
  return list;
}

function activeMessages() {
  const list = [];
  const message = state.xfa.message;
  // Avoid printing the same text twice when the XFA message is also the save-disabled reason.
  if (message && !(state.xfa.canSave === false && message === state.xfa.saveDisabledReason)) list.push(message);
  for (const item of state.messages) {
    if (!list.includes(item)) list.push(item);
  }
  return list;
}

/** True when the viewer container holds something a person can actually see or use. */
function containerHasRenderableContent() {
  const el = state.container;
  if (!el) return false;
  if (
    el.querySelector(
      '[data-testid="pdf-canvas"], [data-testid="annotation-layer"], .pdf-page, canvas, iframe, object, embed, img, svg, video',
    )
  ) {
    return true;
  }
  if (el.querySelector('input, select, textarea, button, a[href], [tabindex], [role="document"], [role="group"]')) {
    return true;
  }
  return el.textContent.trim().length > 0;
}

/* ---------- Field lookup + inline field errors ---------- */

function cssEscape(value) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}

function isFormControl(el) {
  return el instanceof HTMLElement && Boolean(el.matches('input, select, textarea, button'));
}

/** Locate the native widget(s) a PDF field name/id refers to on the current page. */
function findFieldElements(field) {
  if (!state.container || !field) return [];
  const escaped = cssEscape(String(field));
  const selectors = [`[name="${escaped}"]`, `[id="${escaped}"]`, `[data-field-name="${escaped}"]`];
  const seen = new Set();
  const found = [];
  for (const selector of selectors) {
    let nodes;
    try {
      nodes = state.container.querySelectorAll(selector);
    } catch {
      nodes = [];
    }
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || seen.has(node)) continue;
      if (node.classList.contains(FIELD_BUBBLE_CLASS)) continue;
      seen.add(node);
      found.push(node);
    }
  }
  found.sort((a, b) => Number(isFormControl(b)) - Number(isFormControl(a)));
  return found;
}

function fieldPage(field) {
  if (!field) return '';
  const el = findFieldElements(field)[0];
  const pageEl = el && el.closest('.pdf-page');
  if (pageEl && pageEl.dataset.pageNumber) return pageEl.dataset.pageNumber;
  const known = state.fieldPages.get(field);
  return known ? String(known) : '';
}

/** Remember which page each widget belongs to, so errors can link across pages. */
function recordFieldPages(pageNumber) {
  if (!state.container) return;
  const nodes = state.container.querySelectorAll('input[name], select[name], textarea[name], [data-field-name]');
  for (const el of nodes) {
    const name = el.getAttribute('name') || el.getAttribute('data-field-name');
    if (name) state.fieldPages.set(name, pageNumber);
    if (el.id) state.fieldPages.set(el.id, pageNumber);
  }
}

function clearInlineFieldErrors() {
  if (state.container) {
    for (const bubble of state.container.querySelectorAll(`.${FIELD_BUBBLE_CLASS}`)) bubble.remove();
  }
  for (const [el, previous] of markedFields) {
    // The engine owns aria-invalid too; clear it here and let the current
    // activeIssues() list re-mark whatever is still invalid.
    el.removeAttribute('aria-invalid');
    if (previous.describedby === null) el.removeAttribute('aria-describedby');
    else el.setAttribute('aria-describedby', previous.describedby);
  }
  markedFields.clear();
}

/** Attach inline error bubbles and aria-invalid to PDF widgets on the current page. */
function applyInlineFieldErrors(errors) {
  clearInlineFieldErrors();
  if (!state.container || !errors.length) return;

  const grouped = new Map();
  for (const issue of errors) {
    if (!issue.field) continue;
    const els = findFieldElements(issue.field);
    if (!els.length) continue;
    if (!grouped.has(issue.field)) grouped.set(issue.field, { els, messages: [] });
    const entry = grouped.get(issue.field);
    if (issue.message && !entry.messages.includes(issue.message)) entry.messages.push(issue.message);
  }

  let index = 0;
  for (const [, { els, messages }] of grouped) {
    index += 1;
    const bubbleId = `field-inline-error-${index}`;
    const anchor = els.find((el) => el.closest('.pdf-page')) || els[0];

    const bubble = document.createElement('div');
    bubble.className = FIELD_BUBBLE_CLASS;
    bubble.id = bubbleId;
    bubble.textContent = messages.join(' ') || 'This value is not accepted.';

    for (const el of els) {
      if (!markedFields.has(el)) {
        markedFields.set(el, { describedby: el.getAttribute('aria-describedby') });
      }
      el.setAttribute('aria-invalid', 'true');
      const previousDescribedBy = markedFields.get(el).describedby;
      el.setAttribute('aria-describedby', previousDescribedBy ? `${previousDescribedBy} ${bubbleId}` : bubbleId);
    }

    const pageEl = anchor.closest('.pdf-page');
    if (pageEl) {
      pageEl.append(bubble);
      const pageRect = pageEl.getBoundingClientRect();
      const anchorRect = anchor.getBoundingClientRect();
      bubble.style.top = `${Math.round(anchorRect.bottom - pageRect.top + 4)}px`;
      bubble.style.left = '0px';
      const bubbleWidth = bubble.offsetWidth || 200;
      const maxLeft = Math.max(4, pageEl.clientWidth - bubbleWidth - 4);
      const rawLeft = Math.round(anchorRect.left - pageRect.left);
      bubble.style.left = `${Math.min(Math.max(4, rawLeft), maxLeft)}px`;
    } else {
      anchor.insertAdjacentElement('afterend', bubble);
    }
  }
}

function refreshInlineErrors() {
  clearInlineFieldErrors();
  const errors = activeIssues();
  if (errors.length) applyInlineFieldErrors(errors);
}

async function showField(field) {
  if (!state.container || !field) return;
  let els = findFieldElements(field);
  if (!els.length) {
    const pageNum = state.fieldPages.get(field);
    if (pageNum && pageNum !== state.page && isReady()) {
      const moved = await goToPage(String(pageNum), { fromUser: false, announcePage: false });
      if (!moved) return;
      els = findFieldElements(field);
    }
  }
  if (!els.length) return;
  const el = els.find((node) => node.closest('.pdf-page')) || els[0];
  const pageEl = el.closest('.pdf-page');
  if (pageEl) {
    const pageNum = Number(pageEl.dataset.pageNumber);
    if (Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= state.pageCount && pageNum !== state.page) {
      state.page = pageNum;
      if (document.activeElement !== pageInput && pageInput.getAttribute('aria-invalid') !== 'true') {
        pageInput.value = String(pageNum);
      }
      captureMetrics();
      syncControls();
      if (!state.dirty) setStatus(`Page ${pageNum} of ${state.pageCount} · ${zoomText()}`);
    }
    pageEl.scrollIntoView({ block: 'start', inline: 'nearest' });
  }
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
  announce(`Page ${state.page} of ${state.pageCount}. Field ${field}.`);
}

/* ---------- Unified blocking error region (data-testid="error-message") ---------- */

function clearError() {
  if (!state.alert) return;
  state.alert = null;
  renderBlockingError();
}

function clearErrorByKind(kind) {
  if (state.alert && state.alert.kind === kind) clearError();
}

function showError({ title, message, actionLabel, onAction, kind = 'general' }) {
  state.alert = { kind, title, message };
  if (actionLabel && typeof onAction === 'function') {
    state.alert.actionLabel = actionLabel;
    state.alert.onAction = onAction;
  }
  renderBlockingError();
}

function buildErrorItem(issue) {
  const li = document.createElement('li');
  li.className = `feedback-item${issue.field ? '' : ' is-document'}`;

  const text = document.createElement('span');
  text.className = 'feedback-item-text';
  const fieldLabel = document.createElement('strong');
  fieldLabel.className = 'issue-field';
  fieldLabel.textContent = issue.field || 'Document';
  const message = document.createElement('span');
  message.className = 'issue-message';
  message.textContent = issue.message;
  text.append(fieldLabel, document.createTextNode(': '), message);
  li.append(text);

  if (issue.field) {
    const pageNum = fieldPage(issue.field);
    const hasWidget = findFieldElements(issue.field).length > 0;
    if (pageNum) {
      const chip = document.createElement('span');
      chip.className = 'issue-page';
      chip.textContent = `Page ${pageNum}`;
      li.append(chip);
    }
    if (hasWidget || pageNum) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm feedback-goto';
      btn.textContent = 'Show field';
      btn.setAttribute('aria-label', `Show ${issue.field}${pageNum ? ` on page ${pageNum}` : ''}`);
      btn.addEventListener('click', () => {
        showField(issue.field);
      });
      li.append(btn);
    }
  }
  return li;
}

function renderBlockingError() {
  const alert = state.alert;
  const errors = activeIssues();
  const fromSave = state.saveIssues.length > 0;
  const signature = JSON.stringify({
    alert: alert ? [alert.kind, alert.title, alert.message, alert.actionLabel || ''] : null,
    errors: errors.map((issue) => [issue.field, issue.message]),
    fromSave,
    pages: errors.map((issue) => (issue.field ? fieldPage(issue.field) : '')),
  });
  if (signature === state.errorSig) return;

  const hadFocus = !errorMessage.hidden && errorMessage.contains(document.activeElement);
  state.errorSig = signature;
  errorMessage.replaceChildren();

  if (!alert && !errors.length) {
    errorMessage.hidden = true;
    applyInlineFieldErrors([]);
    return;
  }

  const icon = document.createElement('span');
  icon.className = 'blocking-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg>';

  const body = document.createElement('div');
  body.className = 'blocking-body';

  const head = document.createElement('div');
  head.className = 'blocking-head';
  const title = document.createElement('h2');
  title.className = 'blocking-title';
  let titleText;
  if (alert) titleText = alert.title;
  else titleText = fromSave ? 'Fix these issues to save' : 'Form issues';
  title.textContent = titleText;
  const pill = document.createElement('span');
  pill.className = 'feedback-kind';
  pill.textContent = 'Blocks saving';
  head.append(title, pill);
  body.append(head);

  if (alert) {
    const message = document.createElement('p');
    message.className = 'blocking-message';
    message.textContent = alert.message;
    body.append(message);
  }

  if (errors.length) {
    const hint = document.createElement('p');
    hint.className = 'blocking-hint';
    if (alert && fromSave) {
      hint.textContent =
        'Nothing was downloaded. Your input stays visible and editable — correct these values, then choose Save copy again.';
    } else if (alert) {
      hint.textContent = 'Your input stays visible and editable. Correct these values before saving.';
    } else {
      hint.textContent = 'Fix these values before saving a copy. Your input stays visible and editable.';
    }
    body.append(hint);

    const list = document.createElement('ul');
    list.className = 'feedback-list blocking-list';
    for (const issue of errors) list.append(buildErrorItem(issue));
    body.append(list);
  }

  const actions = document.createElement('div');
  actions.className = 'blocking-actions';
  let primaryAction = null;

  if (alert && alert.actionLabel && typeof alert.onAction === 'function') {
    primaryAction = document.createElement('button');
    primaryAction.type = 'button';
    primaryAction.className = 'btn';
    primaryAction.textContent = alert.actionLabel;
    primaryAction.addEventListener('click', () => {
      const handler = state.alert && state.alert.onAction;
      if (typeof handler === 'function') handler();
    });
    actions.append(primaryAction);
  }

  if (alert) {
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'btn btn-icon';
    dismiss.setAttribute('aria-label', 'Dismiss message');
    dismiss.title = 'Dismiss';
    dismiss.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    dismiss.addEventListener('click', () => {
      clearError();
      if (errorMessage.hidden) viewerRegion.focus({ preventScroll: true });
    });
    actions.append(dismiss);
  }

  errorMessage.append(icon, body);
  if (actions.childElementCount) errorMessage.append(actions);
  errorMessage.hidden = false;
  applyInlineFieldErrors(errors);

  if (hadFocus) {
    const target = primaryAction || actions.querySelector('button') || errorMessage.querySelector('.feedback-goto');
    (target || errorMessage).focus();
  }
}

/* ---------- Non-blocking warnings + script messages (data-testid="script-message") ---------- */

function renderNoticePanel(kind, panel, listEl, items) {
  const sigKey = kind === 'warning' ? 'warningSig' : 'messageSig';
  const signature = JSON.stringify(items);
  if (signature === state[sigKey]) {
    panel.hidden = items.length === 0;
    return;
  }
  state[sigKey] = signature;
  listEl.replaceChildren();

  if (!items.length) {
    panel.hidden = true;
    return;
  }
  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'feedback-item';
    const text = document.createElement('span');
    text.className = 'feedback-item-text';
    text.textContent = item;
    li.append(text);
    listEl.append(li);
  }
  panel.hidden = false;
}

function applyScriptFeedback() {
  const warnings = activeWarnings();
  const messages = activeMessages();
  if (warnings.length === 0 && messages.length === 0) state.scriptDismissedSig = null;
  const combinedSig = JSON.stringify([warnings, messages]);
  if (state.scriptDismissedSig && state.scriptDismissedSig === combinedSig) {
    feedbackRegion.hidden = true;
    return;
  }
  renderNoticePanel('warning', warningPanel, warningList, warnings);
  renderNoticePanel('message', messagePanel, messageList, messages);
  feedbackRegion.hidden = warnings.length === 0 && messages.length === 0;
}

function dismissScriptFeedback() {
  const warnings = activeWarnings();
  const messages = activeMessages();
  if (warnings.length === 0 && messages.length === 0) return;
  state.scriptDismissedSig = JSON.stringify([warnings, messages]);
  feedbackRegion.hidden = true;
  viewerRegion.focus({ preventScroll: true });
  announce('Messages dismissed.');
}

function applyFeedback() {
  updateXfaChrome();
  renderBlockingError();
  applyScriptFeedback();
}

function resetFeedback() {
  clearInlineFieldErrors();
  state.engineReportsDirty = false;
  state.liveErrors = [];
  state.saveIssues = [];
  state.warnings = [];
  state.messages = [];
  state.alert = null;
  state.errorSig = null;
  state.warningSig = null;
  state.messageSig = null;
  state.scriptDismissedSig = null;
  state.xfa = readXfa(null);
  state.fieldPages = new Map();
  errorMessage.replaceChildren();
  errorMessage.hidden = true;
  warningList.replaceChildren();
  warningPanel.hidden = true;
  messageList.replaceChildren();
  messagePanel.hidden = true;
  feedbackRegion.hidden = true;
}

/** Called by the PDF engine after edits and validation passes. */
function handleEngineChange(info) {
  if (!state.session) return;

  if (!info || typeof info !== 'object') {
    // Tolerate change callbacks that carry no info object.
    markDirty();
    return;
  }

  if (Number.isInteger(info.pageCount) && info.pageCount > 0) {
    state.pageCount = info.pageCount;
  }
  if (Number.isInteger(info.page) && info.page >= 1 && info.page <= state.pageCount) {
    if (state.page !== info.page) {
      state.page = info.page;
      if (document.activeElement !== pageInput && pageInput.getAttribute('aria-invalid') !== 'true') {
        pageInput.value = String(state.page);
      }
      captureMetrics();
      syncControls();
    }
  }

  // XFA status + save gate carried on every onChange (info wins when present).
  if (info.xfa && typeof info.xfa === 'object') {
    const next = readXfa(info.xfa);
    const prev = state.xfa;
    state.xfa = {
      kind: ['none', 'dynamic', 'hybrid'].includes(info.xfa.kind) ? next.kind : prev.kind,
      supported: typeof info.xfa.supported === 'boolean' ? next.supported : prev.supported,
      canSave: typeof info.xfa.canSave === 'boolean' ? next.canSave : prev.canSave,
      message: typeof info.xfa.message === 'string' ? next.message : prev.message,
      saveDisabledReason:
        typeof info.xfa.saveDisabledReason === 'string' ? next.saveDisabledReason : prev.saveDisabledReason,
      divergenceWarnings: Array.isArray(info.xfa.divergenceWarnings)
        ? next.divergenceWarnings
        : prev.divergenceWarnings,
    };
  }
  if (typeof info.canSave === 'boolean') state.xfa.canSave = info.canSave;
  if (typeof info.saveDisabledReason === 'string' && info.saveDisabledReason.trim()) {
    state.xfa.saveDisabledReason = info.saveDisabledReason.trim();
  } else if (info.saveDisabledReason === null && !(info.xfa && info.xfa.saveDisabledReason)) {
    state.xfa.saveDisabledReason = '';
  }

  if (typeof info.dirty === 'boolean') {
    state.engineReportsDirty = true;
    setDirty(Boolean(info.dirty) && isReady());
  } else {
    markDirty();
  }

  state.liveErrors = normalizeIssueList(info.errors);
  state.warnings = normalizeStringList(info.warnings);
  state.messages = normalizeStringList(info.messages);

  if (state.saveIssues.length) state.saveIssues = [];
  clearErrorByKind('save-validation');
  syncControls();
  applyFeedback();
}

/* ---------- Toolbar state ---------- */

function syncControls() {
  const ready = isReady();
  const locked = state.opening || state.saving || state.printing;

  openBtn.disabled = locked;
  emptyOpenBtn.disabled = locked;

  prevBtn.disabled = !ready || locked || state.page <= 1;
  nextBtn.disabled = !ready || locked || state.page >= state.pageCount;
  pageInput.disabled = !ready || locked;
  goBtn.disabled = !ready || locked;

  zoomOutBtn.disabled = !ready || locked || state.scale <= MIN_SCALE + 0.0001;
  zoomInBtn.disabled = !ready || locked || state.scale >= MAX_SCALE - 0.0001;
  fitBtn.disabled = !ready || locked;

  const canSave = effectiveCanSave();
  const disabledReason = saveDisabledReason();
  saveBtn.disabled = !ready || locked || !canSave;
  saveBtn.title = canSave ? BASE_SAVE_TITLE : disabledReason || 'Saving is disabled for this document.';
  saveBtn.setAttribute(
    'aria-label',
    canSave ? 'Save copy' : `Save copy (disabled: ${disabledReason || 'saving is not available for this document'})`,
  );
  if (canSave) {
    saveDisabledReasonEl.textContent = '';
    saveBtn.removeAttribute('aria-describedby');
  } else {
    saveDisabledReasonEl.textContent = ready
      ? saveDisabledNoticeText(disabledReason)
      : 'Saving is disabled until a supported document is open.';
    saveBtn.setAttribute('aria-describedby', 'saveDisabledReason');
  }
  saveBtnLabel.textContent = state.saving ? 'Saving…' : 'Save copy';
  printBtn.disabled = !ready || locked;
  printBtnLabel.textContent = state.printing ? 'Preparing…' : 'Print';

  zoomLevel.textContent = zoomText();
  pageTotal.textContent = `of ${ready ? state.pageCount : 0}`;

  if (!ready) {
    pageInput.value = '1';
  } else if (document.activeElement !== pageInput) {
    pageInput.value = String(state.page);
  }
}

function setDirty(dirty) {
  if (state.dirty === dirty) {
    dirtyBadge.hidden = !dirty;
    return;
  }
  state.dirty = dirty;
  dirtyBadge.hidden = !dirty;
  if (!isReady()) return;
  if (dirty) {
    setStatus(dirtyStatusText());
  } else if (!state.saving) {
    setStatus(pageStatusText());
  }
}

function markDirty() {
  if (!isReady()) return;
  if (!state.dirty) {
    setDirty(true);
    announce('Document has unsaved edits.');
  }
}

function setOpeningUi(opening, text) {
  state.opening = opening;
  loadingOverlay.hidden = !opening;
  if (opening && text) loadingText.textContent = text;
  updateBusyAttribute();
  syncControls();
}

/* ---------- Metrics (for Fit page) ---------- */

function captureMetrics() {
  if (!state.session) {
    state.baseSize = null;
    return;
  }
  const el =
    currentPageElement() ||
    state.container?.querySelector('canvas') ||
    state.container?.firstElementChild ||
    null;
  if (!el) {
    state.baseSize = null;
    return;
  }
  const rect = el.getBoundingClientRect();
  const renderedScale = state.renderedScale || state.scale || 1;
  if (rect.width > 0 && rect.height > 0 && renderedScale > 0) {
    state.baseSize = { width: rect.width / renderedScale, height: rect.height / renderedScale };
  } else {
    state.baseSize = null;
  }
}

function computeFitScale() {
  captureMetrics();
  if (!state.baseSize || !state.baseSize.width || !state.baseSize.height) return null;
  const styles = getComputedStyle(viewerRegion);
  const padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
  const padY = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0);
  const availW = viewerRegion.clientWidth - padX - 4;
  const availH = viewerRegion.clientHeight - padY - 4;
  if (availW <= 0 || availH <= 0) return null;
  const raw = Math.min(availW / state.baseSize.width, availH / state.baseSize.height);
  const stepped = Math.floor(raw * 100) / 100;
  return clamp(stepped, MIN_SCALE, MAX_SCALE);
}

/* ---------- Rendering / zoom (single page) ---------- */

async function renderAt(scale, page, options = {}) {
  const session = state.session;
  if (!session) return false;

  const prevScale = state.scale;
  const prevPage = state.page;
  const targetScale = clamp(scale, MIN_SCALE, MAX_SCALE);
  const targetPage = clamp(Math.trunc(page) || 1, 1, state.pageCount);
  const seq = ++renderSeq;

  state.rendering = true;
  state.scale = targetScale;
  state.page = targetPage;
  updateBusyAttribute();
  syncControls();
  setStatus(`Rendering page ${targetPage} at ${zoomText()}…`);

  try {
    // Renders ONLY targetPage and replaces the prior page DOM.
    await session.render(targetScale, targetPage);
  } catch (err) {
    if (seq !== renderSeq || session !== state.session) return false;
    state.rendering = false;
    state.scale = prevScale;
    state.page = prevPage;
    updateBusyAttribute();
    syncControls();
    const failedPage = Number.isInteger(err?.pageNumber) ? err.pageNumber : targetPage;
    showError({
      kind: 'render',
      title: `Couldn’t render page ${failedPage}`,
      message: `${friendlyError(err, 'This page could not be drawn.')} Your edits are still here. Retry, or use the page controls to view another page.`,
      actionLabel: 'Retry',
      onAction: () => {
        renderAt(targetScale, targetPage, {
          message: `Rendered page ${targetPage} at ${Math.round(targetScale * 100)} percent.`,
        });
      },
    });
    setStatus(`Couldn’t render page ${failedPage}.`);
    announce(`Could not render page ${failedPage}.`);
    return false;
  }

  if (seq !== renderSeq || session !== state.session) return false;

  state.rendering = false;
  state.renderedScale = targetScale;
  const current = Number(session.currentPage);
  state.page = Number.isInteger(current) && current >= 1 && current <= state.pageCount ? current : targetPage;
  state.scale = targetScale;

  clearErrorByKind('render');
  updateBusyAttribute();
  recordFieldPages(state.page);
  renderBlockingError();
  refreshInlineErrors();
  captureMetrics();
  syncControls();

  if (!state.dirty) setStatus(pageStatusText());
  if (options.message) announce(options.message);
  return true;
}

async function applyZoom(nextScale, message) {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  const target = clamp(nextScale, MIN_SCALE, MAX_SCALE);
  if (Math.abs(target - state.scale) < 0.0005) {
    if (state.scale !== target) {
      state.scale = target;
      state.renderedScale = target;
      syncControls();
    }
    if (message) announce(message);
    return;
  }
  await renderAt(target, state.page, {
    message: message || `Zoom ${Math.round(target * 100)} percent`,
  });
}

function zoomIn() {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  applyZoom(state.scale * ZOOM_FACTOR);
}

function zoomOut() {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  applyZoom(state.scale / ZOOM_FACTOR);
}

async function fitPage() {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  const target = computeFitScale();
  if (target === null) {
    setStatus('Fit page is unavailable for this document.');
    return;
  }
  await applyZoom(target, `Fit page, zoom ${Math.round(target * 100)} percent`);
}

/* ---------- Page navigation (engine-driven, single page) ---------- */

async function goToPage(raw, options = {}) {
  const { fromUser = true, announcePage = true } = options;
  if (!isReady() || state.opening || state.saving || state.printing) return false;

  const current = state.page;
  const rejectInput = (message) => {
    showPageError(message);
    // QA contract: a rejected entry reverts to the current page and leaves no error state.
    pageInput.value = String(current);
    return false;
  };

  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) {
    return rejectInput(`Enter a whole page number from 1 to ${state.pageCount}.`);
  }
  const target = Number(text);
  if (!Number.isInteger(target) || target < 1 || target > state.pageCount) {
    return rejectInput(`Page ${text} is out of range. Enter a page number from 1 to ${state.pageCount}.`);
  }

  hidePageError();
  const session = state.session;
  const seq = ++goToSeq;

  try {
    // 1-based async goToPage: renders ONLY page `target` at the last scale.
    await session.goToPage(target);
  } catch (err) {
    if (session !== state.session || seq !== goToSeq) return false;
    const enginePage = Number(session.currentPage);
    if (Number.isInteger(enginePage) && enginePage >= 1 && enginePage <= state.pageCount) {
      state.page = enginePage;
    }
    pageInput.value = String(state.page);
    syncControls();
    showError({
      kind: 'render',
      title: `Couldn’t open page ${target}`,
      message: friendlyError(err, 'That page could not be shown.'),
      actionLabel: 'Retry',
      onAction: () => {
        goToPage(String(target), { fromUser: false });
      },
    });
    setStatus(`Couldn’t open page ${target}.`);
    announce(`Could not open page ${target}. Still on page ${state.page}.`);
    return false;
  }

  if (session !== state.session || seq !== goToSeq) return false;

  const enginePage = Number(session.currentPage);
  state.page = Number.isInteger(enginePage) && enginePage >= 1 && enginePage <= state.pageCount ? enginePage : target;
  resetViewerScroll();
  pageInput.value = String(state.page);
  recordFieldPages(state.page);
  renderBlockingError();
  refreshInlineErrors();
  captureMetrics();
  syncControls();
  if (!state.dirty) setStatus(pageStatusText());
  if (announcePage) announce(`Page ${state.page} of ${state.pageCount}`);
  return true;
}

function stepPage(delta) {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  const target = clamp(state.page + delta, 1, state.pageCount);
  if (target === state.page) return;
  goToPage(String(target), { fromUser: false });
}

/* ---------- Wheel / trackpad page navigation (Acrobat-style, A14) ----------
 *
 * One deliberate gesture turns at most one page. Wheel deltas are normalised
 * (line/page deltaModes converted to pixels) and accumulated; a turn fires only
 * when the accumulated magnitude reaches WHEEL_TURN_THRESHOLD, so incidental
 * small deltas never turn, and only at the top/bottom edge of the current page
 * (mid-page wheels keep their native scrolling when the page is zoomed taller
 * than the viewer).
 *
 * Momentum tail vs. deliberate reversal (A14 addendum):
 *  - Each completed turn locks its own direction (lockDir) plus the direction
 *    of the turn before it (prevLockDir) until WHEEL_GESTURE_GAP_MS of wheel
 *    silence ends the gesture. A trackpad's decaying momentum tail keeps the
 *    sign of the gesture that produced the turn and never reverses sign, so
 *    same-sign events are discarded outright — including events that arrive
 *    after the in-flight goToPage() has already rendered.
 *  - An opposite-sign run cannot be momentum: it accumulates separately and
 *    fires exactly one reversal turn the moment the in-flight turn resolves
 *    (scheduleWheelFlush runs it after render), then locks both directions so
 *    neither the original tail nor the reversal's own tail can double-step.
 *  - Turns are serialised through one in-flight goToPage() (wheelNav.turning);
 *    completion is the awaited goToPage() resolution, never the engine's
 *    conditional onChange. goToPage() itself owns the pending-edit capture,
 *    page-number input update and accessibility announcement.
 */

const WHEEL_GESTURE_GAP_MS = 150; // wheel silence that ends the current gesture
const WHEEL_TURN_THRESHOLD = 40; // normalised deltaY units needed for one turn
const WHEEL_LINE_UNITS = 16; // deltaMode 1 (lines) → pixels
const WHEEL_FLUSH_DELAY_MS = 60; // post-render check for a pending reversal
const WHEEL_EDGE_SLACK_PX = 1; // sub-pixel slack for the top/bottom edge test
const WHEEL_MOTION_MS = 450; // keep the page-fade class past the animation

const wheelNav = {
  lastTime: 0, // timestamp of the last handled wheel event
  accum: 0, // signed delta units accumulated toward the next turn
  lockDir: 0, // direction of the most recent turn (+1 down / -1 up)
  prevLockDir: 0, // direction of the turn before it (residual-tail guard)
  page: null, // state.page as last seen here (detects external page changes)
  expectedPage: null, // target of the in-flight wheel turn
  turning: false, // a wheel-initiated goToPage() is in flight
  motion: false, // wheel transition in progress (smooth scroll + page fade)
  flushTimer: 0,
  motionTimer: 0,
};

function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Reset the scroll after a page change; smooth only for wheel turns (A14). */
function resetViewerScroll() {
  const behavior = wheelNav.motion && !prefersReducedMotion() ? 'smooth' : 'auto';
  try {
    viewerRegion.scrollTo({ top: 0, behavior });
  } catch {
    viewerRegion.scrollTop = 0;
  }
}

/** Busy/locked state shared with the rest of the UI, plus our own in-flight turn. */
function wheelTurnBusy() {
  return state.rendering || state.opening || state.saving || state.printing || wheelNav.turning;
}

function wheelAtEdge(dir) {
  if (dir > 0) {
    return viewerRegion.scrollHeight - viewerRegion.clientHeight - viewerRegion.scrollTop <= WHEEL_EDGE_SLACK_PX;
  }
  return viewerRegion.scrollTop <= WHEEL_EDGE_SLACK_PX;
}

/** Controls that scroll themselves keep their native wheel behaviour (A14). */
function wheelOverScrollingControl(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('textarea, select, [role="listbox"], #pageInput, .page-input'));
}

function wheelDeltaUnits(event) {
  let units = event.deltaY;
  if (event.deltaMode === 1) units *= WHEEL_LINE_UNITS;
  else if (event.deltaMode === 2) units *= Math.max(1, viewerRegion.clientHeight);
  return units;
}

function clearWheelMotion() {
  window.clearTimeout(wheelNav.motionTimer);
  wheelNav.motionTimer = 0;
  viewer.classList.remove('wheel-turn');
}

function resetWheelNav(page = state.page) {
  window.clearTimeout(wheelNav.flushTimer);
  wheelNav.flushTimer = 0;
  wheelNav.lastTime = 0;
  wheelNav.accum = 0;
  wheelNav.lockDir = 0;
  wheelNav.prevLockDir = 0;
  wheelNav.page = page;
  wheelNav.expectedPage = null;
}

/** A turn consumes its gesture: lock its direction (and the previous one). */
function lockWheelTurn(dir) {
  wheelNav.prevLockDir = wheelNav.lockDir;
  wheelNav.lockDir = dir;
  wheelNav.accum = 0;
}

/** Run an accumulated, not-yet-fired turn once the busy state clears. */
function scheduleWheelFlush() {
  if (wheelNav.flushTimer || wheelNav.accum === 0) return;
  wheelNav.flushTimer = window.setTimeout(() => {
    wheelNav.flushTimer = 0;
    if (!isReady()) return;
    if (wheelTurnBusy()) {
      scheduleWheelFlush();
      return;
    }
    attemptWheelTurn();
  }, WHEEL_FLUSH_DELAY_MS);
}

function attemptWheelTurn() {
  if (!isReady() || wheelTurnBusy()) return;
  const units = wheelNav.accum;
  if (Math.abs(units) < WHEEL_TURN_THRESHOLD) return;
  const dir = units > 0 ? 1 : -1;
  if (wheelNav.lockDir !== 0 && (dir === wheelNav.lockDir || dir === wheelNav.prevLockDir)) {
    // Momentum tail of an open gesture can never start a turn.
    wheelNav.accum = 0;
    return;
  }
  if (!wheelAtEdge(dir)) return; // zoomed: keep scrolling inside the page first
  const target = state.page + dir;
  if (target < 1 || target > state.pageCount) {
    // First/last page: consume the gesture and turn nothing (no-op).
    lockWheelTurn(dir);
    return;
  }
  startWheelTurn(target, dir);
}

async function startWheelTurn(target, dir) {
  wheelNav.turning = true;
  lockWheelTurn(dir);
  wheelNav.expectedPage = target;
  wheelNav.motion = true;
  window.clearTimeout(wheelNav.motionTimer);
  wheelNav.motionTimer = 0;
  viewer.classList.add('wheel-turn');
  try {
    // Same flow as the Previous/Next buttons: the pending edit is captured,
    // the page-number input and the assistive announcement stay in sync.
    await goToPage(String(target), { fromUser: false });
  } catch {
    /* goToPage reports its own errors; never leave the wheel turn stuck */
  } finally {
    wheelNav.turning = false;
    wheelNav.motion = false;
    wheelNav.page = state.page;
    wheelNav.expectedPage = null;
    window.clearTimeout(wheelNav.motionTimer);
    wheelNav.motionTimer = window.setTimeout(clearWheelMotion, WHEEL_MOTION_MS);
    // An opposite-direction reversal accumulated while this turn rendered
    // fires now that the turn has completed (honoured exactly once).
    scheduleWheelFlush();
  }
}

function onViewerWheel(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
  if (!isReady() || state.opening || state.saving || state.printing) return;
  // Modal dialogs (save name / discard) own the wheel while they are open.
  if (saveNameDialog.open || unsavedDialog.open) return;
  if (wheelOverScrollingControl(event.target)) return;

  const dir = event.deltaY > 0 ? 1 : -1;
  const atEdge = wheelAtEdge(dir);
  // At the edge the viewer has nothing left to scroll: keep the gesture from
  // chaining anywhere else. Mid-page wheels keep their native scrolling.
  if (atEdge) event.preventDefault();

  const now = performance.now();
  const freshGesture = wheelNav.lastTime === 0 || now - wheelNav.lastTime > WHEEL_GESTURE_GAP_MS;
  wheelNav.lastTime = now;

  // A page change from the buttons, keys or page entry ends the old gesture.
  if (wheelNav.page === null) {
    wheelNav.page = state.page;
  } else if (state.page !== wheelNav.page) {
    if (state.page === wheelNav.expectedPage) wheelNav.page = state.page;
    else resetWheelNav(state.page);
  }

  if (freshGesture) {
    wheelNav.accum = 0;
    wheelNav.lockDir = 0;
    wheelNav.prevLockDir = 0;
  }

  // Momentum tail: same sign as an open gesture's turns — discard entirely,
  // even when it keeps arriving after the page change has rendered.
  if (wheelNav.lockDir !== 0 && (dir === wheelNav.lockDir || dir === wheelNav.prevLockDir)) return;

  // A clear direction change starts a fresh deliberate accumulation.
  if (wheelNav.accum !== 0 && Math.sign(wheelNav.accum) !== dir) wheelNav.accum = 0;
  wheelNav.accum += wheelDeltaUnits(event);

  if (Math.abs(wheelNav.accum) < WHEEL_TURN_THRESHOLD) return;
  if (wheelTurnBusy()) {
    // Keep the accumulation; the flush runs it the moment the turn completes.
    scheduleWheelFlush();
    return;
  }
  attemptWheelTurn();
}

/* ---------- Save copy ---------- */

function buildCopyName(name) {
  const base = String(name || 'document.pdf').replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base || 'document';
  const lower = stem.toLowerCase();
  let suffix = '-filled';
  if (lower.endsWith('-filled')) suffix = '-edited';
  else if (lower.endsWith('-edited')) suffix = '-copy';
  return `${stem}${suffix}.pdf`;
}

function buildPrintName(name) {
  const base = String(name || 'document.pdf').replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base || 'document';
  const lower = stem.toLowerCase();
  let suffix = '-printed';
  if (lower.endsWith('-printed')) suffix = '-printed-copy';
  else if (lower.endsWith('-printed-copy')) suffix = '-printed-2';
  return `${stem}${suffix}.pdf`;
}

async function toPdfBytes(result) {
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (ArrayBuffer.isView(result)) return new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  if (typeof SharedArrayBuffer !== 'undefined' && result instanceof SharedArrayBuffer) return new Uint8Array(result);
  if (typeof Blob !== 'undefined' && result instanceof Blob) return new Uint8Array(await result.arrayBuffer());
  throw new Error('The PDF engine returned an unsupported data type instead of PDF bytes.');
}

function triggerDownload(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function normalizeSaveFileName(raw, sourceName) {
  let value = String(raw ?? '').trim();
  if (!value) return { ok: false, error: 'Enter a name for the PDF copy.' };
  if (/[\u0000-\u001f\u007f<>:"/\\|?*]/.test(value)) {
    return { ok: false, error: 'The filename can’t contain any of these characters: \\ / : * ? " < > |' };
  }
  if (/[. ]$/.test(value)) {
    return { ok: false, error: 'The filename can’t end with a period or space.' };
  }
  if (!/\.pdf$/i.test(value)) value = `${value}.pdf`;
  if (value.length > 180) {
    return { ok: false, error: 'The filename is too long. Use 180 characters or fewer, including .pdf.' };
  }
  const stem = value.slice(0, -4).trim();
  if (!stem) return { ok: false, error: 'Enter a name before the .pdf extension.' };
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) {
    return { ok: false, error: 'That name is reserved by Windows. Choose a different filename.' };
  }
  if (sourceName && value.toLowerCase() === String(sourceName).trim().toLowerCase()) {
    return { ok: false, error: 'Choose a different name from the original file so it is not replaced.' };
  }
  return { ok: true, name: value };
}

/* ---------- Save filename / location dialog ---------- */

function clearSaveNameError() {
  saveNameError.hidden = true;
  saveNameError.textContent = '';
  saveNameInput.removeAttribute('aria-invalid');
}

function showSaveNameError(message) {
  saveNameError.textContent = message;
  saveNameError.hidden = false;
  saveNameInput.setAttribute('aria-invalid', 'true');
  try {
    saveNameInput.focus();
    saveNameInput.select();
  } catch {
    /* ignore */
  }
}

function openSaveNameDialog(mode = 'copy', suggestedName = '') {
  saveDialogMode = mode === 'print' ? 'print' : 'copy';
  clearSaveNameError();
  if (saveDialogMode === 'print') {
    if (saveNameTitle) saveNameTitle.textContent = 'Name your static PDF';
    if (saveNameDesc) {
      saveNameDesc.textContent =
        'Choose a filename for the flattened, non-editable PDF of all filled pages. Your original PDF is never changed.';
    }
    if (confirmSaveNameBtn) confirmSaveNameBtn.textContent = 'Save static PDF';
    saveNameInput.value = suggestedName || preferredPrintName || buildPrintName(state.fileName);
  } else {
    if (saveNameTitle) saveNameTitle.textContent = 'Name your PDF copy';
    if (saveNameDesc) {
      saveNameDesc.textContent = 'Choose a filename for the copy. Your original PDF is never changed.';
    }
    if (confirmSaveNameBtn) confirmSaveNameBtn.textContent = 'Save PDF';
    saveNameInput.value = suggestedName || preferredCopyName || buildCopyName(state.fileName);
  }
  if (!saveNameDialog.open) saveNameDialog.showModal();
  try {
    saveNameInput.focus();
    const value = saveNameInput.value;
    const dot = value.lastIndexOf('.');
    saveNameInput.setSelectionRange(0, dot > 0 ? dot : value.length);
  } catch {
    /* ignore */
  }
}

function cancelSaveNameDialog() {
  const wasPrint = saveDialogMode === 'print';
  clearSaveNameError();
  if (saveNameDialog.open) saveNameDialog.close('cancel');
  if (state.session) {
    setStatus(state.dirty ? dirtyStatusText() : pageStatusText());
    announce(wasPrint ? 'Print cancelled. Your edits are still here.' : 'Save cancelled. Your edits are still here.');
  }
}

/**
 * Save entry point from the button and Ctrl+S. Chrome/Edge use the native
 * "Save As" picker, which chooses both filename and folder while the click's
 * user activation is still fresh; validation/serialization run only after a
 * location is chosen. Browsers without the File System Access API (or contexts
 * where the picker is blocked) fall back to the in-app filename dialog and a
 * normal Downloads-folder download.
 */
async function chooseNativeHandle(suggestedName) {
  if (typeof window.showSaveFilePicker !== 'function') return { fallback: true };
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }],
      excludeAcceptAllOption: false,
    });
    return handle ? { handle } : { fallback: true };
  } catch (err) {
    if (err && err.name === 'AbortError') return { cancelled: true };
    return { fallback: true };
  }
}

function pdfNameFromHandle(handle, suggested) {
  const chosen = String((handle && handle.name) || suggested || 'document.pdf').trim() || suggested;
  return /\.pdf$/i.test(chosen) ? chosen : `${chosen}.pdf`;
}

async function requestSaveCopy() {
  if (!isReady() || state.opening || state.saving || state.printing || !effectiveCanSave()) return;
  const suggested = preferredCopyName || buildCopyName(state.fileName);
  const picked = await chooseNativeHandle(suggested);
  if (picked.cancelled) {
    if (state.session) {
      setStatus(state.dirty ? dirtyStatusText() : pageStatusText());
      announce('Save cancelled. Your edits are still here.');
    }
    return;
  }
  if (!picked.handle) {
    openSaveNameDialog('copy', suggested);
    return;
  }
  const copyName = pdfNameFromHandle(picked.handle, suggested);
  preferredCopyName = copyName;
  await saveCopyToHandle(picked.handle, copyName);
}

/* ---------- Print: flattened static PDF of all filled pages ---------- */

async function requestPrintStaticPdf() {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  if (!state.session || typeof state.session.buildStaticPrintPdf !== 'function') {
    showError({
      kind: 'print',
      title: 'Printing is unavailable',
      message: 'This document engine cannot create a static PDF. Reload the app and try again.',
    });
    return;
  }
  const suggested = preferredPrintName || buildPrintName(state.fileName);
  const picked = await chooseNativeHandle(suggested);
  if (picked.cancelled) {
    if (state.session) {
      setStatus(state.dirty ? dirtyStatusText() : pageStatusText());
      announce('Print cancelled. Your edits are still here.');
    }
    return;
  }
  if (!picked.handle) {
    openSaveNameDialog('print', suggested);
    return;
  }
  const copyName = pdfNameFromHandle(picked.handle, suggested);
  preferredPrintName = copyName;
  await printStaticPdfToHandle(picked.handle, copyName);
}

async function writeBytesToHandle(handle, bytes, errorPrefix) {
  let writable = null;
  try {
    writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  } catch (err) {
    try {
      await writable?.abort?.();
    } catch {
      /* ignore */
    }
    const detail = friendlyError(err, '');
    throw new Error(`${errorPrefix}${detail ? ` ${detail}` : ''}`.trim());
  }
}

async function printStaticPdfToHandle(handle, copyName) {
  await printStaticPdfCore({
    copyName,
    successNote: 'The static PDF was written to the location you chose.',
    retry: () => printStaticPdfToHandle(handle, copyName),
    deliver: async (bytes) => writeBytesToHandle(handle, bytes, 'The static PDF could not be written to the chosen location.'),
  });
}

async function printStaticPdfViaDownload(copyName) {
  await printStaticPdfCore({
    copyName,
    successNote: 'Check your browser’s Downloads folder.',
    retry: () => printStaticPdfViaDownload(copyName),
    deliver: async (bytes) => {
      triggerDownload(bytes, copyName);
    },
  });
}

async function printStaticPdfCore({ copyName, successNote, deliver, retry }) {
  if (!isReady() || state.opening || state.saving || state.printing) return;
  const session = state.session;
  if (!session || typeof session.buildStaticPrintPdf !== 'function') return;

  state.printing = true;
  updateBusyAttribute();
  syncControls();
  const pageLabel = `${state.pageCount} page${state.pageCount === 1 ? '' : 's'}`;
  setStatus(`Preparing a static PDF of all ${pageLabel} with the filled values…`);
  announce(`Preparing a static PDF of all ${pageLabel} for printing.`);

  try {
    const raw = await session.buildStaticPrintPdf();
    if (session !== state.session) return;
    const bytes = await toPdfBytes(raw);
    if (!bytes || bytes.byteLength === 0) {
      throw new Error('The PDF engine returned an empty static PDF.');
    }
    await deliver(bytes);
    clearErrorByKind('print');
    // Printing a static copy does not save the editable document, so the
    // dirty/unsaved state is intentionally left unchanged.
    setStatus(`Saved a static PDF as “${copyName}”. ${successNote}`);
    announce(`Static PDF saved as ${copyName}. ${successNote}`);
  } catch (err) {
    if (session !== state.session) return;
    const detail = friendlyError(err, 'The static PDF could not be created.');
    showError({
      kind: 'print',
      title: 'Couldn’t create the static PDF',
      message: `${detail} No file was saved. Your edits are still here.`,
      actionLabel: 'Retry print',
      onAction: () => {
        retry();
      },
    });
    setStatus('Print failed. Your edits are still here.');
    announce('Couldn’t create the static PDF. No file was saved. Your edits are still here.');
  } finally {
    if (session === state.session) {
      state.printing = false;
      updateBusyAttribute();
      syncControls();
    }
  }
}

async function saveCopyToHandle(handle, copyName) {
  await saveCopyCore({
    copyName,
    successNote: 'The file was written to the location you chose.',
    retry: () => saveCopyToHandle(handle, copyName),
    deliver: async (bytes) => {
      let writable = null;
      try {
        writable = await handle.createWritable();
        await writable.write(bytes);
        await writable.close();
      } catch (err) {
        try {
          await writable?.abort?.();
        } catch {
          /* ignore */
        }
        throw new Error(`The copy could not be written to the chosen location. ${friendlyError(err, '')}`.trim());
      }
    },
  });
}

async function saveCopyViaDownload(copyName) {
  await saveCopyCore({
    copyName,
    successNote: 'Check your browser’s Downloads folder.',
    retry: () => saveCopyViaDownload(copyName),
    deliver: async (bytes) => {
      triggerDownload(bytes, copyName);
    },
  });
}

async function saveCopyCore({ copyName, successNote, deliver, retry }) {
  if (!isReady() || state.opening || state.saving || !effectiveCanSave()) return;
  const session = state.session;

  state.saving = true;
  updateBusyAttribute();
  syncControls();
  setStatus('Checking fields and preparing your filled copy…');
  let bytesReady = false;

  try {
    // save() validates every field and document action before producing bytes.
    const raw = await session.save();
    if (session !== state.session) return;
    const bytes = await toPdfBytes(raw);
    if (!bytes || bytes.byteLength === 0) {
      throw new Error('The PDF engine returned an empty file.');
    }
    bytesReady = true;

    // Only bytes returned by a successful save() are written/delivered.
    await deliver(bytes);

    state.saveIssues = [];
    state.liveErrors = [];
    clearErrorByKind('save');
    clearErrorByKind('save-validation');
    applyFeedback();
    setDirty(false);
    setStatus(`Saved a copy as “${copyName}”. ${successNote}`);
    announce(`Copy saved as ${copyName}. ${successNote}`);
  } catch (err) {
    if (session !== state.session) return;
    const rawDetail = friendlyError(err, 'The edited PDF could not be created.');
    const issues = normalizeIssueList(err && err.issues);

    if (issues.length) {
      // Validation rejection: block the save, keep every value editable.
      state.saveIssues = issues;
      showError({
        kind: 'save-validation',
        title: 'Couldn’t save your copy — fix the listed issues',
        message: `${stripRetryAdvice(rawDetail) || rawDetail} No copy was saved. Your edits are still here and editable.`,
      });
      setStatus('Save blocked: fix the listed issues. Your edits are still here.');
      announce('Save blocked. Fix the listed form issues. No copy was saved.');
    } else if (isPermanentXfaSaveFailure(err, rawDetail)) {
      // Permanent XFA save limitation (e.g. XFA datasets cannot be written or
      // verified safely): never show retry advice, never deliver, keep edits
      // and dirty state, and make Save disabled with the reason from now on.
      const cleanDetail =
        stripRetryAdvice(rawDetail) ||
        'The saved XFA data could not be verified, so this XFA document cannot be saved safely.';
      state.xfa = { ...state.xfa, canSave: false, saveDisabledReason: cleanDetail };
      state.liveErrors = [];
      state.saveIssues = [];
      showError({
        kind: 'save-permanent',
        title: 'Couldn’t save this XFA copy',
        message: `${cleanDetail} Your edits are still here and no copy was saved. Saving is now disabled for this document.`,
      });
      applyFeedback();
      syncControls();
      setStatus(`Saving is disabled: ${cleanDetail}`);
      announce(
        `Couldn’t save this XFA copy. ${cleanDetail} Your edits are still here and no copy was saved. Saving is now disabled for this document.`,
      );
    } else {
      const detail = stripRetryAdvice(rawDetail) || rawDetail;
      // If serialization succeeded but writing to the chosen location failed,
      // the engine already emitted dirty=false; restore the unsaved indicator
      // so the user knows the edits still need saving.
      if (bytesReady) setDirty(true);
      showError({
        kind: 'save',
        title: 'Couldn’t save your copy',
        message: `${detail} Your edits are still here and no copy was saved.`,
        actionLabel: 'Retry save',
        onAction: () => {
          retry();
        },
      });
      setStatus('Save failed. Your edits are still here.');
      announce('Save failed. Your edits are still here.');
    }
  } finally {
    if (session === state.session) {
      state.saving = false;
      updateBusyAttribute();
      syncControls();
    }
  }
}

/* ---------- Opening / replacing documents ---------- */

function validatePickedFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    return 'No file was selected. Choose a PDF file to open.';
  }
  const name = file.name || 'This file';
  if (typeof file.size === 'number' && file.size === 0) {
    return `“${name}” is empty (0 bytes). Choose a PDF that contains at least one page.`;
  }
  const looksLikePdfName = PDF_NAME.test(file.name || '');
  const looksLikePdfType = file.type === 'application/pdf';
  if (!looksLikePdfName && !looksLikePdfType) {
    return `“${name}” is not a PDF file. Choose a file whose name ends in .pdf.`;
  }
  return '';
}

function resetFileInput() {
  try {
    fileInput.value = '';
  } catch {
    /* ignore */
  }
}

function resetToEmptyDocument() {
  const oldSession = state.session;
  const oldContainer = state.container;
  clearInlineFieldErrors();
  renderSeq += 1;
  goToSeq += 1;
  state.session = null;
  state.container = null;
  state.token = null;
  state.fileName = '';
  preferredCopyName = '';
  preferredPrintName = '';
  state.pageCount = 0;
  state.page = 1;
  state.scale = 1;
  state.renderedScale = 1;
  state.baseSize = null;
  state.dirty = false;
  state.rendering = false;
  resetWheelNav(1);
  clearWheelMotion();
  resetFeedback();

  if (oldSession) {
    try {
      oldSession.destroy();
    } catch (err) {
      console.warn('Previous PDF session failed to dispose cleanly.', err);
    }
  }
  if (oldContainer) oldContainer.remove();
  for (const child of Array.from(viewer.querySelectorAll('.pdf-stage'))) child.remove();
  viewer.hidden = true;
  emptyState.hidden = false;
  docName.textContent = 'No document open';
  docName.title = 'No document open';
  document.title = 'PDFReader';
  dirtyBadge.hidden = true;
  app.dataset.state = 'empty';
  hidePageError();
  syncControls();
}

function requestOpen(file) {
  if (!file || state.opening || state.saving || state.printing) return;

  if (state.session && state.dirty) {
    pendingFile = file;
    unsavedDialog.returnValue = '';
    if (typeof unsavedDialog.showModal === 'function') {
      if (!unsavedDialog.open) unsavedDialog.showModal();
    } else {
      pendingFile = null;
      if (window.confirm('Discard unsaved edits and open another PDF?')) openFile(file);
    }
    return;
  }

  openFile(file);
}

async function openFile(file) {
  const seq = ++openSeq;
  clearError();
  hidePageError();
  resetFileInput();

  // Replace the current document immediately: a failed open must never leave
  // stale pages or fields under a new selection.
  resetToEmptyDocument();
  const displayName = file && file.name ? file.name : 'file';
  setStatus(`Opening “${displayName}”…`);
  setOpeningUi(true, `Opening “${displayName}”…`);

  const stage = document.createElement('div');
  stage.className = 'pdf-stage';
  stage.setAttribute('aria-hidden', 'true');
  viewer.append(stage);

  const fail = (title, message, err) => {
    stage.remove();
    if (seq !== openSeq) return;
    state.rendering = false;
    setOpeningUi(false);
    showError({ kind: 'open', title, message });
    setStatus('No document opened.');
    announce(`${title}. ${message}`);
    if (err) console.warn(title, err);
  };

  const problem = validatePickedFile(file);
  if (problem) {
    fail('That file can’t be opened', problem);
    return;
  }

  let bytes;
  try {
    const buffer = await file.arrayBuffer();
    bytes = new Uint8Array(buffer);
  } catch (err) {
    fail(
      `Couldn’t open “${displayName}”`,
      `The file could not be read. ${friendlyError(err, 'Check that the file still exists and is readable.')}`,
      err,
    );
    return;
  }

  if (seq !== openSeq) {
    stage.remove();
    return;
  }

  if (bytes.byteLength === 0) {
    fail(`Couldn’t open “${displayName}”`, `“${displayName}” is empty (0 bytes). Choose a PDF that contains at least one page.`);
    return;
  }

  if (typeof openPdf !== 'function') {
    fail(
      'PDF engine unavailable',
      'The PDF engine module (src/pdf.js) does not export an openPdf function. No document can be opened until that module is restored.',
    );
    return;
  }

  const token = { id: seq };
  let session;
  try {
    session = await openPdf(bytes, stage, (info) => {
      if (state.session && state.token === token) handleEngineChange(info);
    });
  } catch (err) {
    fail(`Couldn’t open “${displayName}”`, friendlyError(err, 'This PDF could not be opened.'), err);
    return;
  }

  if (seq !== openSeq) {
    try {
      if (session && typeof session.destroy === 'function') session.destroy();
    } catch {
      /* ignore */
    }
    stage.remove();
    return;
  }

  const count = Number(session?.pageCount);
  if (
    !session ||
    typeof session !== 'object' ||
    !Number.isInteger(count) ||
    count < 1 ||
    typeof session.render !== 'function' ||
    typeof session.save !== 'function' ||
    typeof session.destroy !== 'function' ||
    typeof session.goToPage !== 'function'
  ) {
    try {
      if (session && typeof session.destroy === 'function') session.destroy();
    } catch {
      /* ignore */
    }
    fail(
      'PDF engine incompatible',
      'The PDF engine module (src/pdf.js) returned a session that does not match the expected openPdf contract ({ pageCount, currentPage, render, goToPage, save, destroy }). No document was opened.',
    );
    return;
  }

  // ---- Commit the new document ----
  clearInlineFieldErrors();
  resetFeedback();
  state.session = session;
  state.container = stage;
  state.token = token;
  state.fileName = displayName;
  preferredCopyName = '';
  preferredPrintName = '';
  state.pageCount = count;
  const startPage = Number(session.currentPage);
  state.page = Number.isInteger(startPage) && startPage >= 1 && startPage <= count ? startPage : 1;
  state.scale = 1;
  state.renderedScale = 1;
  state.baseSize = null;
  state.dirty = false;
  state.rendering = false;

  // XFA status + overall save capability (also covers top-level canSave for signed documents).
  state.xfa = readSessionXfa(session);

  stage.removeAttribute('aria-hidden');
  emptyState.hidden = true;
  viewer.hidden = false;
  docName.textContent = displayName;
  docName.title = displayName;
  document.title = `${displayName} — PDFReader`;
  dirtyBadge.hidden = true;
  app.dataset.state = 'ready';

  applyFeedback();
  setOpeningUi(false);
  syncControls();

  // First render: render(scale, 1) draws ONLY page 1.
  viewerRegion.scrollTop = 0;
  const rendered = await renderAt(1, 1);
  if (!rendered || state.session !== session) return;

  // Never present an XFA document as a blank success or as a usable document
  // when the engine reports supported=false: clear it and show a blocking,
  // plain-language XFA render error instead.
  if (state.xfa.kind !== 'none' && (state.xfa.supported === false || !containerHasRenderableContent())) {
    const xfa = { ...state.xfa };
    const message =
      xfa.message ||
      xfa.saveDisabledReason ||
      (xfa.supported
        ? 'This XFA form could not be displayed: no page content or interactive controls were produced.'
        : 'This PDF uses an XFA form that this app cannot display. Only standard AcroForm PDFs are supported.');
    resetToEmptyDocument();
    setOpeningUi(false);
    showError({ kind: 'open', title: 'This XFA form can’t be displayed', message });
    setStatus('No document opened.');
    announce(`This XFA form cannot be displayed. ${message}`);
    return;
  }

  // Start with the whole first page in view when it fits the window.
  await fitPage();
  if (state.session !== session) return;

  const pagesLabel = `${count} page${count === 1 ? '' : 's'}`;
  if (!state.dirty) setStatus(pageStatusText());
  const viewNote = hybridXfa()
    ? ' Shown in AcroForm view; XFA datasets may diverge from the AcroForm field values when saved.'
    : '';
  const saveNote = effectiveCanSave() ? '' : ` Saving is disabled: ${saveDisabledReason()}`;
  announce(
    `Opened ${state.fileName}. ${pagesLabel}. Showing page ${state.page} at ${Math.round(state.scale * 100)} percent.${viewNote}${saveNote}`,
  );
}

/* ---------- Unsaved-changes dialog ---------- */

unsavedDialog.addEventListener('close', () => {
  // A close event queued by a previous opening can arrive after the dialog was
  // reopened; ignore it while the dialog is visibly open.
  if (unsavedDialog.open) return;

  const file = pendingFile;
  pendingFile = null;
  const confirmed = unsavedDialog.returnValue === 'confirm';
  unsavedDialog.returnValue = '';

  if (confirmed && file) {
    openFile(file);
    return;
  }
  resetFileInput();
  if (state.session) {
    setStatus(state.dirty ? 'Kept your current document and edits.' : pageStatusText());
    announce('Opening cancelled. Your current document is unchanged.');
  }
});

/* ---------- Event wiring ---------- */

function chooseFile() {
  if (state.opening || state.saving || state.printing) return;
  resetFileInput();
  fileInput.click();
}

openBtn.addEventListener('click', chooseFile);
emptyOpenBtn.addEventListener('click', chooseFile);

fileInput.addEventListener('change', () => {
  const file = fileInput.files && fileInput.files[0];
  resetFileInput();
  if (file) requestOpen(file);
});

prevBtn.addEventListener('click', () => stepPage(-1));
nextBtn.addEventListener('click', () => stepPage(1));

pageForm.addEventListener('submit', (event) => {
  event.preventDefault();
  goToPage(pageInput.value);
});

pageInput.addEventListener('input', () => {
  if (!pageError.hidden) hidePageError();
});

pageInput.addEventListener('focus', () => {
  pageInput.select();
});

zoomOutBtn.addEventListener('click', zoomOut);
zoomInBtn.addEventListener('click', zoomIn);
fitBtn.addEventListener('click', fitPage);
saveBtn.addEventListener('click', requestSaveCopy);
printBtn.addEventListener('click', requestPrintStaticPdf);
dismissScriptBtn.addEventListener('click', dismissScriptFeedback);

// Filename dialog (fallback when the native Save As picker is unavailable).
saveNameInput.addEventListener('input', () => {
  if (!saveNameError.hidden) clearSaveNameError();
});
cancelSaveNameBtn.addEventListener('click', cancelSaveNameDialog);
saveNameDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  cancelSaveNameDialog();
});
saveNameForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const result = normalizeSaveFileName(saveNameInput.value, state.fileName);
  if (!result.ok) {
    showSaveNameError(result.error);
    return;
  }
  const mode = saveDialogMode;
  if (mode === 'print') preferredPrintName = result.name;
  else preferredCopyName = result.name;
  clearSaveNameError();
  if (saveNameDialog.open) saveNameDialog.close('confirm');
  if (mode === 'print') printStaticPdfViaDownload(result.name);
  else saveCopyViaDownload(result.name);
});

// Fallback dirty tracking for engines that do not report info.dirty on onChange.
const onWidgetEdit = (event) => {
  if (!state.session || !state.container) return;
  if (event.target === state.container) return;
  if (state.container.contains(event.target) && !state.engineReportsDirty) markDirty();
};
viewer.addEventListener('input', onWidgetEdit);
viewer.addEventListener('change', onWidgetEdit);

// Acrobat-style wheel/trackpad page navigation (A14). Non-passive so the
// handler can stop native scrolling once the current page edge is reached.
viewerRegion.addEventListener('wheel', onViewerWheel, { passive: false });

window.addEventListener('beforeunload', (event) => {
  if (!state.dirty) return undefined;
  event.preventDefault();
  event.returnValue = '';
  return '';
});

window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return;
  if (unsavedDialog.open || saveNameDialog.open) return;

  const key = String(event.key || '').toLowerCase();
  const mod = event.ctrlKey || event.metaKey;

  if (mod && !event.altKey && key === 'o') {
    event.preventDefault();
    if (!openBtn.disabled) chooseFile();
    return;
  }
  if (mod && !event.altKey && key === 'p') {
    event.preventDefault();
    if (!printBtn.disabled) requestPrintStaticPdf();
    return;
  }
  if (mod && !event.altKey && key === 's') {
    event.preventDefault();
    if (!saveBtn.disabled) {
      requestSaveCopy();
    } else if (isReady() && !state.opening && !state.saving && !state.printing && !effectiveCanSave()) {
      // Shortcut must behave exactly like the disabled button: no-op, no
      // download, and show/announce the reason.
      notifySaveDisabled();
    }
    return;
  }
  if (mod || event.altKey) return;
  if (isEditableTarget(event.target)) return;

  if (event.key === 'ArrowLeft' && !prevBtn.disabled) {
    event.preventDefault();
    stepPage(-1);
  } else if (event.key === 'ArrowRight' && !nextBtn.disabled) {
    event.preventDefault();
    stepPage(1);
  }
});

/* Drag and drop anywhere in the window */

function dragHasFiles(event) {
  const dt = event.dataTransfer;
  if (!dt) return false;
  if (dt.types && typeof dt.types.length === 'number') {
    for (let i = 0; i < dt.types.length; i += 1) {
      if (dt.types[i] === 'Files') return true;
    }
    return false;
  }
  return true;
}

function hideDropOverlay() {
  dragDepth = 0;
  dropOverlay.hidden = true;
}

window.addEventListener('dragenter', (event) => {
  if (!dragHasFiles(event) || state.opening || state.saving || state.printing) return;
  event.preventDefault();
  dragDepth += 1;
  dropOverlay.hidden = false;
});

window.addEventListener('dragover', (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer && !state.opening && !state.saving) event.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (event) => {
  if (!dragHasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0 || event.relatedTarget === null) hideDropOverlay();
});

window.addEventListener('drop', (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  hideDropOverlay();
  if (state.opening || state.saving || state.printing) return;
  const files = event.dataTransfer && event.dataTransfer.files;
  if (files && files.length > 0) requestOpen(files[0]);
});

window.addEventListener('blur', hideDropOverlay);

/* ---------- Start ---------- */

function init() {
  syncControls();
  setStatus(IDLE_STATUS);
  if (typeof openPdf !== 'function') {
    showError({
      kind: 'open',
      title: 'PDF engine unavailable',
      message:
        'The PDF engine module (src/pdf.js) does not export an openPdf function. No document can be opened until that module is restored.',
    });
    setStatus('PDF engine unavailable.');
  }
}

init();
