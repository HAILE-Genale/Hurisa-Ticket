import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json' with { type: 'json' };
import om from './locales/om.json' with { type: 'json' };
import am from './locales/am.json' with { type: 'json' };

const resources = { en, om, am };

await i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: Object.fromEntries(Object.entries(resources).map(([language, translation]) => [language, { translation }])),
    fallbackLng: 'en',
    supportedLngs: ['en', 'om', 'am'],
    load: 'languageOnly',
    nonExplicitSupportedLngs: true,
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'hurisa-language',
      caches: ['localStorage'],
    },
    interpolation: { escapeValue: false },
    initImmediate: false,
  });

export const languageNames = {
  en: 'English',
  om: 'Afaan Oromo',
  am: 'Amharic',
};

export function languageLocale(language = i18n.resolvedLanguage) {
  return { en: 'en-ET', om: 'om-ET', am: 'am-ET' }[language] || 'en-ET';
}

export default i18n;
