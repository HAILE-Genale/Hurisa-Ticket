import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const languages = ['en', 'om', 'am'];
const resources = Object.fromEntries(languages.map((language) => [
  language,
  JSON.parse(readFileSync(resolve('locales', `${language}.json`), 'utf8')),
]));
const appSource = readFileSync('App.jsx', 'utf8');

 test('English, Afaan Oromo, and Amharic resources have identical keys', () => {
  const englishKeys = Object.keys(resources.en).sort();
  for (const language of languages.slice(1)) {
    assert.deepEqual(Object.keys(resources[language]).sort(), englishKeys, `${language} resource keys differ from English`);
  }
});

test('all locale values preserve interpolation placeholders', () => {
  const placeholders = (value) => [...value.matchAll(/\{\{\w+\}\}/g)].map((match) => match[0]).sort();
  for (const key of Object.keys(resources.en)) {
    for (const language of languages.slice(1)) {
      assert.deepEqual(placeholders(resources[language][key]), placeholders(resources.en[key]), `${language}: ${key}`);
    }
  }
});

test('every static i18next key used by the React app exists in all locales', () => {
  const keys = [...appSource.matchAll(/\bt\((["'])(.*?)\1/g)].map((match) => match[2]);
  for (const key of keys) {
    for (const language of languages) assert.ok(resources[language][key] !== undefined, `${language} is missing ${key}`);
  }
});
