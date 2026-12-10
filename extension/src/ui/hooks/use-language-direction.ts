import { useEffect } from 'react';
import { languageDirection, resolveInterfaceLanguage } from '@metheus/common/settings';

/**
 * Direction of the interface for a language ('rtl' for Arabic...). Sets it on the page (`dir` on <html>: tabs,
 * alignment and flex rows mirror by themselves) and returns it for the MUI theme (`direction`), which needs
 * both. For pages we own: options, popup and side panel. Not for iframes injected into other sites.
 *
 * Also sets `lang` on <html>: it stayed "en" in every language, so screen readers read German with English
 * rules, and `hyphens: auto` could not split a long word ("Erscheinungsbild") that does not fit in a tab.
 */
export const useLanguageDirection = (language?: string) => {
    const direction = languageDirection(language);
    const lang = resolveInterfaceLanguage(language);

    useEffect(() => {
        document.documentElement.dir = direction;
    }, [direction]);

    useEffect(() => {
        document.documentElement.lang = lang;
    }, [lang]);

    return direction;
};
