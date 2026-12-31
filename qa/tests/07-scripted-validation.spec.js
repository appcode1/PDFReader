import {
  test,
  expect,
  ui,
  openScriptedPdf,
  textField,
  commitField,
  waitForCanvasRendered,
  expectScriptMessage,
  expectNoScriptMessage,
} from './app-fixtures.js';

test.describe('Scripted PDFs - keystroke validation and event.rc rejection', () => {
  test('blocks invalid required, number/range, date, ZIP, phone and email values while keeping bad input editable and preserved', async ({
    page,
  }) => {
    await openScriptedPdf(page, 'validation');
    await waitForCanvasRendered(page);

    // Initial valid values from the fixture.
    await expect(textField(page, 'requiredName')).toHaveValue('Ada');
    await expect(textField(page, 'age')).toHaveValue('30');
    await expect(textField(page, 'visitDate')).toHaveValue('12/31/26');
    await expect(textField(page, 'zip')).toHaveValue('02139');
    await expect(textField(page, 'phone')).toHaveValue('555-010-1234');
    await expect(textField(page, 'email')).toHaveValue('ada@example.com');
    await expectNoScriptMessage(page);

    const badThenGood = async ({ field, bad, message, good }) => {
      const control = textField(page, field);
      await control.fill(bad);
      await commitField(control);
      await expectScriptMessage(page, message);
      // The rejected text stays in the control for correction and remains editable.
      await expect(control, `${field} must remain editable after rejection`).toBeEditable();
      await expect(control, `${field} must preserve the rejected text`).toHaveValue(bad);

      await control.fill(good);
      await commitField(control);
      // Wait for the corrected commit to finish clearing the blocking field
      // error before moving on (the input event alone clears messages early).
      await expect(ui.errorMessage(page)).toBeHidden();
      await expectNoScriptMessage(page);
      await expect(control).toHaveValue(good);
    };

    // Required: empty value rejected with app.alert, then corrected.
    await badThenGood({
      field: 'requiredName',
      bad: '',
      message: /RequiredName is required/i,
      good: 'Grace',
    });

    // Number and range: non-numeric and out-of-range values rejected separately.
    {
      const age = textField(page, 'age');
      await age.fill('abc');
      await commitField(age);
      await expectScriptMessage(page, /Age must be a number/i);
      await expect(age).toBeEditable();
      await expect(age).toHaveValue('abc');

      await age.fill('12');
      await commitField(age);
      await expectScriptMessage(page, /Age must be between 18 and 120/i);
      await expect(age).toBeEditable();
      await expect(age).toHaveValue('12');

      await age.fill('42');
      await commitField(age);
      await expect(ui.errorMessage(page)).toBeHidden();
      await expectNoScriptMessage(page);
      await expect(age).toHaveValue('42');
    }

    // Date: AFDate_Keystroke(2) rejects an impossible MM/DD/YY date.
    await badThenGood({
      field: 'visitDate',
      bad: '13/40/26',
      message: /date|time|format|match/i,
      good: '01/15/27',
    });

    // ZIP: wrong length and non-digits rejected.
    {
      const zip = textField(page, 'zip');
      for (const bad of ['1234', '12a45']) {
        await zip.fill(bad);
        await commitField(zip);
        await expectScriptMessage(page, /ZIP code must be 5 digits/i);
        await expect(zip).toBeEditable();
        await expect(zip).toHaveValue(bad);
      }
      await zip.fill('94107');
      await commitField(zip);
      await expect(ui.errorMessage(page)).toBeHidden();
      await expectNoScriptMessage(page);
      await expect(zip).toHaveValue('94107');
    }

    // Phone: must be ddd-ddd-dddd.
    await badThenGood({
      field: 'phone',
      bad: '555-12',
      message: /Phone number must be 10 digits/i,
      good: '617-555-0142',
    });

    // Email: must contain local@domain.tld.
    await badThenGood({
      field: 'email',
      bad: 'not-an-email',
      message: /Email must look like name@example\.com/i,
      good: 'ada@qa.test',
    });

    // All corrected values are still in place and no alert remains.
    await expect(textField(page, 'requiredName')).toHaveValue('Grace');
    await expect(textField(page, 'age')).toHaveValue('42');
    await expect(textField(page, 'visitDate')).toHaveValue('01/15/27');
    await expect(textField(page, 'zip')).toHaveValue('94107');
    await expect(textField(page, 'phone')).toHaveValue('617-555-0142');
    await expect(textField(page, 'email')).toHaveValue('ada@qa.test');
    await expectNoScriptMessage(page);
  });

  test('blocks saving while a rejected value stays in the field, surfaces error-message, and saves after correction', async ({
    page,
  }) => {
    await openScriptedPdf(page, 'validation');
    await waitForCanvasRendered(page);

    const age = textField(page, 'age');
    await age.fill('12');
    await commitField(age);
    await expectScriptMessage(page, /Age must be between 18 and 120/i);
    await expect(age).toHaveValue('12');
    await expect(age).toBeEditable();

    const downloads = [];
    page.on('download', (download) => downloads.push(download));

    // A rejected value must block serialization: error-message carries the
    // blocking issue and no file may be downloaded.
    await ui.savePdf(page).click();
    const error = ui.errorMessage(page);
    await expect(error).toBeVisible();
    await expect(error).toContainText(/age|18|120|fix|invalid|value|issue/i);
    await expect(age).toBeEditable();
    await expect(age).toHaveValue('12');
    await page.waitForTimeout(750);
    expect(downloads, 'no download may be produced while save is blocked').toHaveLength(0);

    // Correcting the value clears the blocking error and allows the save.
    await age.fill('42');
    await commitField(age);
    await expect(error).toBeHidden();
    await expectNoScriptMessage(page);
    await expect(age).toHaveValue('42');

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await ui.savePdf(page).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const suggestedName = download.suggestedFilename();
    expect(suggestedName).toMatch(/\.pdf$/i);
    expect(suggestedName).not.toBe('scripted-validation.pdf');
  });
});
