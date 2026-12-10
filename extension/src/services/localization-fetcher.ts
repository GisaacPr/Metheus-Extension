import { supportedLanguages as defaultSupportedLanguages } from '@metheus/common/settings';
import type { PublicPath } from 'wxt/browser';

interface Localization {
    lang: string;
    strings: any;
}

// Language codes as named in common/locales (en, es, pt...). Anything else is never requested.
const languageCodePattern = /^[a-z]{2,3}$/;

/**
 * Strings always come from the locales bundled in the extension (common/locales, copied to asbplayer-locales/
 * by the build). The extension used to download a config and translations from asbplayer's server, which
 * replaced Metheus' texts and language list with asbplayer's.
 */
export const fetchLocalization = async (lang: string): Promise<Localization> => {
    if (inPageFrame()) {
        // A content script's fetch of an extension file works, but Chrome logs "Unsafe attempt to load URL" in the
        // page console on every load: the background reads it instead.
        const loc = await browser.runtime
            .sendMessage({ sender: 'metheus-client', message: { command: 'get-localization', lang } })
            .catch(() => undefined);
        if (loc && typeof (loc as Localization).lang === 'string') return loc as Localization;
    }
    return (await bundledStringsForLang(lang)) ?? (await bundledStringsForLang('en'))!;
};

const inPageFrame = () =>
    typeof browser !== 'undefined' &&
    typeof browser.runtime?.sendMessage === 'function' &&
    typeof location !== 'undefined' &&
    !/^(chrome|moz)-extension:$/.test(location.protocol);

export const fetchSupportedLanguages = async (): Promise<string[]> => defaultSupportedLanguages;

const bundledStringsForLang = async (lang: string): Promise<Localization | undefined> => {
    if (!languageCodePattern.test(lang)) {
        return undefined;
    }

    try {
        const response = await fetch(browser.runtime.getURL(`/asbplayer-locales/${lang}.json` as PublicPath));

        if (!response.ok) {
            return undefined;
        }

        return { lang, strings: await response.json() };
    } catch (e) {
        return undefined;
    }
};
