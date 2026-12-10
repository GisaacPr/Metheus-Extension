const translationCache = new Map<string, string>();
const MAX_CACHED_TRANSLATIONS = 500;
// Oldest entry out first: a long session on subtitle-heavy pages must not grow this map without limit.
const rememberTranslation = (key: string, value: string) => {
    translationCache.delete(key);
    translationCache.set(key, value);
    if (translationCache.size > MAX_CACHED_TRANSLATIONS) {
        const oldest = translationCache.keys().next().value;
        if (oldest !== undefined) translationCache.delete(oldest);
    }
};
const pendingRequests = new Map<string, Promise<{ translated: string | null; provider: string }>>();

export const translateViaGtx = async (text: string, sourceLang: string, targetLang: string): Promise<string | null> => {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
        sourceLang
    )}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;

    try {
        const response = await fetch(url, {
            method: 'GET',
            signal: AbortSignal.timeout(8000),
        });

        if (!response.ok) {
            return null;
        }

        const payload: any = await response.json().catch(() => null);
        const chunks = payload?.[0];
        if (!Array.isArray(chunks)) {
            return null;
        }

        const translated = chunks
            .map((chunk: any) => (Array.isArray(chunk) ? chunk[0] : null))
            .filter((part: any) => typeof part === 'string' && part.length > 0)
            .join('');

        return translated || null;
    } catch {
        return null;
    }
};

// Chrome's built-in Translator API (on device, free; desktop Chrome 138+, top-level pages and same-origin frames).
// One translator per language pair, kept for the life of the page. `null` = the pair is not supported.
const nativeTranslators = new Map<string, { translate: (text: string) => Promise<string> } | null>();
// Pairs being probed or downloaded: calls made meanwhile go straight to the network route.
const nativeBusy = new Set<string>();
const NATIVE_TIMEOUT_MS = 2500;

// Some browsers expose the API but never answer (seen in an embedded Chromium): nothing may wait on it forever.
const within = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> =>
    Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);

const nativeTranslator = async (sourceLang: string, targetLang: string) => {
    const api = (globalThis as any).Translator;
    if (!api?.create || !sourceLang || sourceLang === 'auto') {
        // The API needs the source language; callers that do not know it use the network route.
        return null;
    }

    const key = `${sourceLang}:${targetLang}`;
    if (nativeTranslators.has(key)) {
        return nativeTranslators.get(key) ?? null;
    }
    if (nativeBusy.has(key)) {
        return null;
    }

    const pair = { sourceLanguage: sourceLang, targetLanguage: targetLang };
    nativeBusy.add(key);
    try {
        const availability = await within(Promise.resolve(api.availability(pair)), NATIVE_TIMEOUT_MS);
        if (availability === undefined || availability === 'unavailable') {
            // No answer or unsupported pair: not asked again on this page.
            nativeTranslators.set(key, null);
            return null;
        }
        if (availability === 'available') {
            const translator = (await within(Promise.resolve(api.create(pair)), NATIVE_TIMEOUT_MS)) ?? null;
            nativeTranslators.set(key, translator);
            return translator;
        }
    } finally {
        nativeBusy.delete(key);
    }

    // The language pack must be downloaded first, which Chrome only starts after a click or key press. The download
    // runs in the background: this call (and the ones made while it lasts) is answered by the network route.
    if ((globalThis as any).navigator?.userActivation?.isActive) {
        nativeBusy.add(key);
        void Promise.resolve(api.create(pair))
            .then((translator: any) => nativeTranslators.set(key, translator))
            .catch(() => undefined)
            .finally(() => nativeBusy.delete(key));
    }
    return null;
};

export const translateWithBrowserApi = async (
    text: string,
    targetLang: string,
    sourceLang: string = 'auto'
): Promise<string | null> => {
    try {
        const translator = await nativeTranslator(sourceLang.split('-')[0].toLowerCase(), targetLang);
        if (!translator) {
            return null;
        }
        const out = await within(translator.translate(text), NATIVE_TIMEOUT_MS);
        return typeof out === 'string' && out.trim() ? out : null;
    } catch {
        return null;
    }
};

export const resolveIdentityTranslation = (text: string, sourceLang: string, targetLang: string): string | null => {
    const normalizedText = text.trim();
    const normalizedSource = (sourceLang || 'auto').trim().toLowerCase();
    const normalizedTarget = (targetLang || '').trim().toLowerCase();

    if (!normalizedText || !normalizedTarget) {
        return null;
    }

    if (normalizedSource !== 'auto' && normalizedSource === normalizedTarget) {
        return normalizedText;
    }

    return null;
};

const inPageContext = () => {
    const protocol = (globalThis as any).location?.protocol;
    return (
        !!(globalThis as any).chrome?.runtime?.id && protocol !== 'chrome-extension:' && protocol !== 'moz-extension:'
    );
};

const translateViaBackground = async (text: string, sourceLang: string, targetLang: string): Promise<string | null> => {
    try {
        const response = await (globalThis as any).chrome.runtime.sendMessage({
            type: 'METHEUS_TRANSLATE_REQUEST',
            payload: { text, sourceLang, targetLang },
        });
        return typeof response?.translated === 'string' && response.translated ? response.translated : null;
    } catch {
        return null;
    }
};

export const translateWithExtensionProviders = async (
    text: string,
    targetLang: string,
    sourceLang: string = 'auto'
): Promise<{ translated: string | null; provider: string }> => {
    const normalizedText = text.trim();
    const normalizedSource = sourceLang || 'auto';

    if (!normalizedText) {
        return { translated: null, provider: 'none' };
    }

    const identity = resolveIdentityTranslation(normalizedText, normalizedSource, targetLang);
    if (identity) {
        return { translated: identity, provider: 'identity' };
    }

    const cacheKey = `${normalizedSource}:${targetLang}:${normalizedText}`;
    const cached = translationCache.get(cacheKey);
    if (cached) {
        return { translated: cached, provider: 'cache' };
    }

    const pending = pendingRequests.get(cacheKey);
    if (pending) {
        return pending;
    }

    const requestPromise = (async () => {
        const local = await translateWithBrowserApi(normalizedText, targetLang, normalizedSource);
        if (local) {
            rememberTranslation(cacheKey, local);
            return { translated: local, provider: 'browser-native' };
        }

        // A content script fetches with the page's origin and Google blocks it by CORS: ask the background.
        const directGtx = inPageContext()
            ? await translateViaBackground(normalizedText, normalizedSource, targetLang)
            : await translateViaGtx(normalizedText, normalizedSource, targetLang);
        if (directGtx) {
            rememberTranslation(cacheKey, directGtx);
            return { translated: directGtx, provider: 'gtx-direct' };
        }

        return { translated: null, provider: 'none' };
    })();

    pendingRequests.set(cacheKey, requestPromise);

    try {
        return await requestPromise;
    } finally {
        pendingRequests.delete(cacheKey);
    }
};

export const clearBrowserTranslationCache = () => {
    translationCache.clear();
    nativeTranslators.clear();
    nativeBusy.clear();
};
