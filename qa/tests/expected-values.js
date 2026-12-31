/** Shared expectations for the QA fixture. These are independent of the app. */

export const SOURCE_FILENAME = 'qa-form-fixture.pdf';
export const INVALID_FILENAME = 'invalid-text.pdf';
export const PAGE_COUNT = 3;

export const RADIO_OPTIONS = ['Email', 'Phone', 'Post'];
export const COUNTRIES = ['United Kingdom', 'United States', 'Canada', 'Germany'];
export const INTERESTS = ['Mathematics', 'Computing', 'Literature', 'Physics'];

/** Initial values baked into qa-form-fixture.pdf by fixtures/generate.js. */
export const INITIAL = Object.freeze({
  fullName: 'Ada Lovelace',
  subscribe: false,
  contactMethod: 'Phone',
  country: 'United Kingdom',
  interests: ['Mathematics'],
  referenceCode: 'REF-000',
  newsletter: true,
});

/** Values the browser tests enter before saving and reopening the copy. */
export const EDITS = Object.freeze({
  fullName: 'Ada 42',
  subscribe: true,
  contactMethod: 'Email',
  country: 'Canada',
  interests: ['Computing', 'Literature'],
  referenceCode: 'QA-2026',
  newsletter: false,
});

export const FIELD_LAYOUT = Object.freeze({
  1: ['fullName', 'subscribe', 'contactMethod', 'contactMethod', 'contactMethod', 'country', 'interests'],
  2: ['referenceCode', 'newsletter'],
  3: [],
});
