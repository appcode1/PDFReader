import {
  test,
  expect,
  openScriptedPdf,
  textField,
  commitField,
  waitForCanvasRendered,
  expectScriptMessage,
  expectNoScriptMessage,
} from './app-fixtures.js';

test.describe('Scripted PDFs - script failure and recovery', () => {
  test('surfaces a thrown handler/document-function error clearly, then accepts and applies a corrected value', async ({
    page,
  }) => {
    await openScriptedPdf(page, 'errors');
    await waitForCanvasRendered(page);

    await expect(textField(page, 'safeField')).toHaveValue('OK-1');
    await expectNoScriptMessage(page);

    // qaStrictCheck (document function) calls an undefined helper for values
    // starting with ERR, producing a runtime script failure.
    const safeField = textField(page, 'safeField');
    await safeField.fill('ERR-1');
    await commitField(safeField);
    const message = await expectScriptMessage(
      page,
      /qaStrictCheck|ERR|unsupported|undefined|script|error|failed/i,
    );
    await expect(message).toContainText(/qaStrictCheck|ERR|undefined|unsupported/i);
    // The failing value stays editable for correction; the handler did not
    // reach its value-assignment statement.
    await expect(safeField).toBeEditable();
    await expect(safeField).toHaveValue('ERR-1');

    // Correcting the value re-runs the custom handler successfully; it
    // assigns "Accepted: OK-2" to the field through event.value. Engine
    // warnings from the earlier failure may remain listed for the session.
    await safeField.fill('OK-2');
    await commitField(safeField);
    await expect(safeField).toHaveValue('Accepted: OK-2');
    await expect(safeField).toBeEditable();
    await expect(safeField).not.toHaveAttribute('aria-invalid', 'true');
  });
});
