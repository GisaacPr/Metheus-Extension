import { useMemo, useState, useCallback, useRef, useEffect } from 'react';
import { fetchLocalization } from '../services/localization-fetcher';
import { SettingsProvider } from '@metheus/common/settings';
import { ExtensionSettingsStorage } from '../services/extension-settings-storage';
import { translateWithExtensionProviders } from '../services/browser-translation';
import {
    getCachedDefinitionTranslation,
    getCachedPhraseTranslation,
    persistDefinitionTranslation,
    persistPhraseTranslation,
} from '../services/language-cache';

const lookupLocalizedString = (strings: any, key: string): string | undefined => {
    let current = strings;
    for (const part of key.split('.')) {
        if (current === null || typeof current !== 'object') return undefined;
        current = current[part];
    }
    return typeof current === 'string' ? current : undefined;
};

// Minimal i18n: textos en inglés por defecto, traducidos con las cadenas empaquetadas del idioma si existen.
export const useTranslation = () => {
    const settingsProvider = useMemo(() => new SettingsProvider(new ExtensionSettingsStorage()), []);
    // `locale` = idioma nativo (destino de las traducciones); `uiLocale` = idioma de la interfaz (textos del popup).
    const [locale, setLocale] = useState<string>('en');
    const [uiLocale, setUiLocale] = useState<string>('en');
    const [strings, setStrings] = useState<any>(undefined);

    useEffect(() => {
        let cancelled = false;
        fetchLocalization(uiLocale)
            .then((localization) => {
                if (!cancelled) setStrings(localization.strings);
            })
            .catch(() => {
                if (!cancelled) setStrings(undefined);
            });
        return () => {
            cancelled = true;
        };
    }, [uiLocale]);

    const refreshLocale = useCallback(async () => {
        try {
            const settings = (await settingsProvider.getAll()) as Record<string, any>;
            // getAll() solo devuelve claves de defaultSettings: ln_cached_* se leen directo del storage.
            let cached: Record<string, unknown> = {};
            try {
                cached = (await browser.storage.local.get([
                    'ln_cached_native_language',
                    'ln_cached_interface_language',
                ])) as Record<string, unknown>;
            } catch {
                // Sin storage: quedan los ajustes.
            }
            const asString = (value: unknown) => (typeof value === 'string' ? value : '');

            const nextUiLocale = settings['language'] || asString(cached.ln_cached_interface_language) || 'en';
            const nextLocale = asString(cached.ln_cached_native_language) || nextUiLocale;

            if (typeof nextUiLocale === 'string' && nextUiLocale.length > 0) {
                setUiLocale(nextUiLocale);
            }
            if (typeof nextLocale === 'string' && nextLocale.length > 0) {
                setLocale(nextLocale);
            }
        } catch {
            setLocale('en');
            setUiLocale('en');
        }
    }, [settingsProvider]);

    useEffect(() => {
        refreshLocale();
    }, [refreshLocale]);

    useEffect(() => {
        const runtimeListener = (request: any) => {
            const command = request?.message?.command ?? request?.command;
            if (command === 'settings-updated' || command === 'METHEUS_CONFIG_UPDATED') {
                refreshLocale();
            }
        };

        const storageListener = (changes: any) => {
            const changed = Object.keys(changes || {});
            const localeKeyChanged = changed.some(
                (key) =>
                    key.includes('language') ||
                    key.includes('ln_cached_native_language') ||
                    key.includes('ln_cached_interface_language')
            );
            if (localeKeyChanged) {
                refreshLocale();
            }
        };

        browser.runtime.onMessage.addListener(runtimeListener);
        browser.storage.onChanged.addListener(storageListener);

        return () => {
            browser.runtime.onMessage.removeListener(runtimeListener);
            browser.storage.onChanged.removeListener(storageListener);
        };
    }, [refreshLocale]);

    return {
        t: (key: string, params?: any) => {
            const map: Record<string, string> = {
                'dictionary.popup.searching': 'Searching…',
                'dictionary.popup.enriching': 'Fetching more…',
                'dictionary.popup.no_def_title': 'Word not found',
                'dictionary.popup.no_def_desc': 'We couldn’t find a definition for this word.',
                'dictionary.popup.ai_result': 'AI fallback result',
                'dictionary.popup.status.new': 'New',
                'dictionary.popup.status.learning': 'Learning',
                'dictionary.popup.status.known': 'Known',
                'dictionary.popup.saved': 'Saved',
                'dictionary.popup.save': 'Save',
                'dictionary.popup.tabs.definitions': 'Definitions',
                'dictionary.popup.tabs.examples': 'Examples',
                'dictionary.popup.tabs.details': 'Details',
                'dictionary.popup.no_examples': 'No examples available for this word.',
                'dictionary.popup.no_definitions': 'No definitions available.',
                'dictionary.popup.no_metadata': 'No detailed metadata available for this word.',
                'dictionary.popup.dictionary_downloading':
                    'The {{language}} dictionary is still downloading ({{progress}}%). Until it finishes, some words may show as unknown.',
                'dictionary.popup.dictionary_missing':
                    'The {{language}} dictionary is not downloaded, so words show as unknown. Download it from the Metheus settings.',
                'dictionary.popup.card_failed': 'The card could not be created. Try again.',
                'dictionary.popup.card_empty': 'There is nothing to save in this card.',
                'dictionaryPopup.new': 'New',
                'dictionaryPopup.learning': 'Learning',
                'dictionaryPopup.save': 'Save',
                'dictionaryPopup.saved': 'Saved',
                'dictionaryPopup.addCard': 'Card',
                'dictionaryPopup.known': 'Known',
                'dictionaryPopup.close': 'Close',
                'dictionaryPopup.listenToExample': 'Listen to example',
                'dictionaryPopup.speakWord': 'Listen to pronunciation',
                'dictionaryPopup.toggleTranslation': 'Expand or collapse translation',
                'dictionaryPopup.dialogLabel': params?.word ? `Dictionary: ${params.word}` : 'Dictionary',
            };
            const interpolate = (text: string) =>
                text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name) =>
                    params && name in params ? String(params[name]) : match
                );
            const localized = strings ? lookupLocalizedString(strings, key) : undefined;
            if (localized !== undefined) {
                return interpolate(localized);
            }
            if (key === 'dictionary.popup.no_def_desc' && params?.word) {
                return `We couldn’t find a definition for “${params.word}”.`;
            }
            return map[key] ? interpolate(map[key]) : key;
        },
        locale,
    };
};

/**
 * Ready-made translation of an expert definition or example of `word`, from the package of the language pair that
 * the background keeps (services/sense-translations.ts). null when the package does not have it.
 */
const packMemo = new Map<string, Promise<string | null>>();
const readPackTranslation = (word: string, text: string, sourceLang: string, targetLang: string) => {
    const key = `${sourceLang}:${targetLang}:${word}:${text}`;
    let hit = packMemo.get(key);
    if (!hit) {
        hit = Promise.resolve(
            browser.runtime.sendMessage({
                sender: 'metheus-client',
                message: {
                    command: 'dictionary-sense-translations',
                    messageId: `sense-tr-${Date.now()}`,
                    source: sourceLang,
                    target: targetLang,
                    word,
                    texts: [text],
                },
            })
        )
            .then((res: any) => (typeof res?.translations?.[text] === 'string' ? res.translations[text] : null))
            .catch(() => null);
        packMemo.set(key, hit);
        void hit.then((value) => {
            if (!value) packMemo.delete(key);
        });
    }
    return hit;
};

export const useGoogleTranslation = () => {
    const settingsProvider = useMemo(() => new SettingsProvider(new ExtensionSettingsStorage()), []);
    // Stable identity: consumers list translateText in effect dependencies.
    return useMemo(
        () => ({
            translateText: async (
                text: string,
                targetLang: string,
                sourceLang?: string,
                cacheOptions?: {
                    cacheKind?: 'phrase' | 'definition';
                    sourceFingerprint?: string | null;
                    sourceScope?: 'public-shared' | 'private-local';
                    /** Dictionary word whose definition or example this is: tries the translation package first. */
                    word?: string;
                }
            ) => {
                const normalizedText = text.trim();
                if (!normalizedText) return null;

                if (cacheOptions?.word && sourceLang && sourceLang !== 'auto') {
                    const packed = await readPackTranslation(cacheOptions.word, normalizedText, sourceLang, targetLang);
                    if (packed) return packed;
                }

                if (cacheOptions?.cacheKind === 'definition') {
                    const cached = await getCachedDefinitionTranslation(
                        settingsProvider,
                        sourceLang || 'auto',
                        targetLang,
                        normalizedText
                    );
                    if (cached?.translatedText) {
                        return cached.translatedText;
                    }
                } else if (cacheOptions?.cacheKind === 'phrase') {
                    const cached = await getCachedPhraseTranslation(
                        sourceLang || 'auto',
                        targetLang,
                        normalizedText,
                        cacheOptions.sourceFingerprint || 'local'
                    );
                    if (cached?.translatedText) {
                        return cached.translatedText;
                    }
                }

                const result = await translateWithExtensionProviders(text, targetLang, sourceLang);
                if (result.translated) {
                    if (cacheOptions?.cacheKind === 'definition') {
                        await persistDefinitionTranslation(
                            settingsProvider,
                            sourceLang || 'auto',
                            targetLang,
                            normalizedText,
                            result.translated
                        );
                    } else if (cacheOptions?.cacheKind === 'phrase') {
                        await persistPhraseTranslation({
                            sourceLanguage: sourceLang || 'auto',
                            targetLanguage: targetLang,
                            text: normalizedText,
                            translatedText: result.translated,
                            sourceFingerprint: cacheOptions.sourceFingerprint,
                            sourceScope: cacheOptions.sourceScope,
                        });
                    }
                }

                return result.translated;
            },
        }),
        [settingsProvider]
    );
};

// Professional TTS with system fallback
export const useTTS = (options: { language: string }) => {
    const [isPlaying, setIsPlaying] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const stop = useCallback(() => {
        try {
            if (audioRef.current) {
                audioRef.current.pause();
                audioRef.current.src = '';
                audioRef.current = null;
            }
        } catch {
            // ignore
        }
        try {
            window.speechSynthesis.cancel();
        } catch {
            // ignore
        }
        setIsPlaying(false);
    }, []);

    useEffect(() => () => stop(), [stop]);

    const speakWithSystem = useCallback(
        async (text: string) => {
            setIsPlaying(true);
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = options.language;
            utterance.onend = () => setIsPlaying(false);
            utterance.onerror = () => setIsPlaying(false);
            window.speechSynthesis.speak(utterance);
        },
        [options.language]
    );

    const speak = useCallback(
        async (text: string) => {
            stop();
            await speakWithSystem(text);
        },
        [speakWithSystem, stop]
    );

    return {
        speak,
        stop,
        state: { isPlaying },
    };
};
