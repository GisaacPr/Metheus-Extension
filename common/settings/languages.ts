/**
 * Languages that can be learned: the ones with a bundled dictionary. Not the interface languages: a language
 * can be offered in the interface without a dictionary (and the other way round). A test in the extension
 * keeps this equal to `SUPPORTED_LANGUAGES` in services/metheus-dictionary.ts.
 */
export const targetLanguages = ['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'zh', 'ko', 'ru'] as const;

/**
 * Interface languages: the same ones as the web (Metheus/src/locales), one `common/locales/<code>.json` each.
 * Regional codes are not separate languages: pt-BR and pt_BR are `pt` (the web's `pt` is Brazilian Portuguese),
 * zh-CN and zh-TW are `zh`.
 */
export const interfaceLanguages = [
    'ar',
    'da',
    'de',
    'el',
    'en',
    'es',
    'fi',
    'fr',
    'hi',
    'it',
    'ja',
    'ko',
    'nl',
    'no',
    'pl',
    'pt',
    'ru',
    'sv',
    'tr',
    'zh',
] as const;

export type InterfaceLanguage = (typeof interfaceLanguages)[number];

/** Each language in its own name: whoever needs to switch back must be able to read the entry. */
export const interfaceLanguageNames: Record<InterfaceLanguage, string> = {
    ar: 'العربية',
    da: 'Dansk',
    de: 'Deutsch',
    el: 'Ελληνικά',
    en: 'English',
    es: 'Español',
    fi: 'Suomi',
    fr: 'Français',
    hi: 'हिन्दी',
    it: 'Italiano',
    ja: '日本語',
    ko: '한국어',
    nl: 'Nederlands',
    no: 'Norsk',
    pl: 'Polski',
    pt: 'Português',
    ru: 'Русский',
    sv: 'Svenska',
    tr: 'Türkçe',
    zh: '中文',
};

// Codes browsers report for a language we ship under another code (Norwegian Bokmål / Nynorsk).
const languageAliases: Record<string, InterfaceLanguage> = { nb: 'no', nn: 'no' };

/**
 * The interface language for a browser or stored value ('en-US', 'es-419', 'pt_BR', 'zh-TW', 'nb'...), or
 * undefined when we have none for it. Only the primary subtag counts: `getUILanguage()` returns regional
 * codes, so comparing the whole string never matched anything but 'es' or 'fr'.
 */
export const matchInterfaceLanguage = (value?: string | null): InterfaceLanguage | undefined => {
    const primary = (value ?? '').trim().split(/[-_]/)[0].toLowerCase();
    const code = languageAliases[primary] ?? primary;
    return (interfaceLanguages as readonly string[]).includes(code) ? (code as InterfaceLanguage) : undefined;
};

export const resolveInterfaceLanguage = (value?: string | null): InterfaceLanguage =>
    matchInterfaceLanguage(value) ?? 'en';

const rtlLanguages = ['ar', 'dv', 'fa', 'he', 'iw', 'ps', 'ug', 'ur', 'yi'];

export type TextDirection = 'ltr' | 'rtl';

export const languageDirection = (value?: string | null): TextDirection =>
    rtlLanguages.includes((value ?? '').trim().split(/[-_]/)[0].toLowerCase()) ? 'rtl' : 'ltr';
