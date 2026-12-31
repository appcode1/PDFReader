/* PDFReader - dedicated worker hosting the bounded PDF script interpreter
 * (owner: David).
 *
 * The worker has no DOM access. As defence in depth, ambient network/storage
 * entry points are cleared before any message is processed; the interpreter
 * itself only resolves its own allowlisted built-ins and never uses eval,
 * Function, or host objects.
 */

import { ScriptRuntime } from './pdf-js-interpreter.js';

const BLOCKED_GLOBALS = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'WebAssembly',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
  'localStorage',
  'sessionStorage',
  'document',
  'window',
];

for (const key of BLOCKED_GLOBALS) {
  try {
    Object.defineProperty(self, key, { value: undefined, writable: false, configurable: false });
  } catch {
    try {
      self[key] = undefined;
    } catch {
      /* ignore */
    }
  }
}

let runtime = null;

self.onmessage = (event) => {
  const message = event.data || {};
  const { id, type } = message;
  try {
    if (type === 'init') {
      runtime = new ScriptRuntime();
      const result = runtime.loadDocumentScripts(Array.isArray(message.scripts) ? message.scripts : []);
      self.postMessage({
        id,
        ok: true,
        warnings: result.warnings,
        messages: result.messages,
        fieldValues: result.fieldValues || {},
      });
      return;
    }
    if (type === 'action') {
      if (!runtime) runtime = new ScriptRuntime();
      const result = runtime.runAction(message.request || {});
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === 'reset') {
      runtime = null;
      self.postMessage({ id, ok: true });
      return;
    }
    self.postMessage({ id, ok: false, error: `Unknown worker message type: ${String(type)}` });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error && error.message ? error.message : String(error),
    });
  }
};
