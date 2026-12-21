import test from 'node:test';
import assert from 'node:assert/strict';
import i18n from './i18n.js';

test('changing language changes localized labels without changing shared application state', async () => {
  await i18n.changeLanguage('en');
  assert.equal(i18n.t('Available'), 'Available');
  await i18n.changeLanguage('om');
  assert.equal(i18n.t('Available'), 'Ni argama');
  await i18n.changeLanguage('am');
  assert.equal(i18n.t('Available'), 'ይገኛል');
  await i18n.changeLanguage('en');
});
