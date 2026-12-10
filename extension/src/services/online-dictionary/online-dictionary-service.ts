import { DictionaryEntry } from '../metheus-dictionary';
import { OnlineDictionaryProvider, OnlineLookupResult } from './types';
import { db } from '../db/dictionary-db';

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GLOBAL_TIMEOUT_MS = 2500;
// Per-provider results kept in RAM (the streaming popup path asks one provider at a time and used to hit the
// network again on every hover of the same word). Only non-empty results are kept: an empty array may just be
// a timeout, and must not look like "not found".
const PROVIDER_RESULT_TTL_MS = 10 * 60 * 1000;
const PROVIDER_RESULT_MAX = 300;

type LazyProviderDefinition = {
    name: string;
    supportedLanguages: readonly string[];
    timeout: number;
    load: () => Promise<OnlineDictionaryProvider>;
};

const PROVIDER_DEFINITIONS: readonly LazyProviderDefinition[] = [
    {
        name: 'Free Dictionary API',
        supportedLanguages: ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'ru', 'ar', 'tr', 'hi', 'sv'],
        timeout: 2000,
        load: async () => {
            const { FreeDictionaryProvider } = await import('./free-dictionary-provider');
            return new FreeDictionaryProvider();
        },
    },
    {
        name: 'Wiktionary',
        supportedLanguages: [
            'en',
            'es',
            'fr',
            'de',
            'it',
            'pt',
            'ja',
            'zh',
            'ko',
            'vi',
            'ru',
            'ar',
            'hi',
            'tr',
            'pl',
            'nl',
            'sv',
            'id',
            'el',
            'hu',
            'la',
        ],
        timeout: 2500,
        load: async () => {
            const { WiktionaryProvider } = await import('./wiktionary-provider');
            return new WiktionaryProvider();
        },
    },
    {
        name: 'Jisho',
        supportedLanguages: ['ja'],
        timeout: 2000,
        load: async () => {
            const { JishoProvider } = await import('./jisho-provider');
            return new JishoProvider();
        },
    },
    {
        name: 'NIKL Korean',
        supportedLanguages: ['ko'],
        timeout: 2000,
        load: async () => {
            const { NiklKoreanProvider } = await import('./nikl-korean-provider');
            return new NiklKoreanProvider();
        },
    },
    {
        name: 'Tatoeba',
        supportedLanguages: [
            'en',
            'es',
            'fr',
            'de',
            'it',
            'pt',
            'ja',
            'zh',
            'ko',
            'vi',
            'ru',
            'ar',
            'hi',
            'tr',
            'pl',
            'nl',
            'sv',
            'id',
            'el',
            'hu',
            'la',
        ],
        timeout: 2000,
        load: async () => {
            const { TatoebaProvider } = await import('./tatoeba-provider');
            return new TatoebaProvider();
        },
    },
];

const normalizeLanguage = (language: string): string => language.trim().toLowerCase().split('-')[0];

export class OnlineDictionaryService {
    private readonly _providerPromises = new Map<string, Promise<OnlineDictionaryProvider>>();
    private _enabled: boolean = true;
    private readonly _providerResults = new Map<string, { at: number; entries: DictionaryEntry[] }>();
    private readonly _providerInflight = new Map<string, Promise<OnlineLookupResult>>();

    setEnabled(enabled: boolean): void {
        this._enabled = enabled;
    }

    get isEnabled(): boolean {
        return this._enabled;
    }

    getCompatibleProviderNames(language: string): string[] {
        const normalizedLanguage = normalizeLanguage(language);
        return PROVIDER_DEFINITIONS.filter((provider) => provider.supportedLanguages.includes(normalizedLanguage)).map(
            (provider) => provider.name
        );
    }

    private getProviderDefinition(providerName: string, language: string): LazyProviderDefinition | undefined {
        const normalizedLanguage = normalizeLanguage(language);
        return PROVIDER_DEFINITIONS.find(
            (provider) => provider.name === providerName && provider.supportedLanguages.includes(normalizedLanguage)
        );
    }

    private async loadProvider(definition: LazyProviderDefinition): Promise<OnlineDictionaryProvider> {
        const cachedPromise = this._providerPromises.get(definition.name);
        if (cachedPromise) {
            return cachedPromise;
        }
        const providerPromise = definition.load().catch((error) => {
            this._providerPromises.delete(definition.name);
            throw error;
        });
        this._providerPromises.set(definition.name, providerPromise);
        return providerPromise;
    }

    async lookupSingleProvider(word: string, language: string, providerName: string): Promise<OnlineLookupResult> {
        if (!this._enabled) {
            return { entries: [], fromCache: false, sources: [] };
        }
        const normalizedLanguage = normalizeLanguage(language);
        const definition = this.getProviderDefinition(providerName, normalizedLanguage);
        if (!definition) {
            return { entries: [], fromCache: false, sources: [] };
        }
        const key = `${providerName}|${normalizedLanguage}|${word.trim().toLowerCase()}`;
        const hit = this._providerResults.get(key);
        if (hit && Date.now() - hit.at < PROVIDER_RESULT_TTL_MS) {
            return { entries: hit.entries, fromCache: true, sources: [providerName] };
        }
        const running = this._providerInflight.get(key);
        if (running) return running;

        const job = (async (): Promise<OnlineLookupResult> => {
            try {
                const provider = await this.loadProvider(definition);
                const signal = AbortSignal.timeout(definition.timeout);
                const entries = await provider.lookup(word, normalizedLanguage, signal);
                for (const entry of entries) {
                    entry.source = 'api';
                }
                if (entries.length > 0) {
                    this._providerResults.delete(key);
                    this._providerResults.set(key, { at: Date.now(), entries });
                    if (this._providerResults.size > PROVIDER_RESULT_MAX) {
                        const oldest = this._providerResults.keys().next().value;
                        if (oldest !== undefined) this._providerResults.delete(oldest);
                    }
                }
                return { entries, fromCache: false, sources: entries.length > 0 ? [providerName] : [] };
            } catch {
                return { entries: [], fromCache: false, sources: [] };
            } finally {
                this._providerInflight.delete(key);
            }
        })();
        this._providerInflight.set(key, job);
        return job;
    }

    clearProviderCache(): void {
        this._providerResults.clear();
    }

    async lookup(word: string, language: string): Promise<OnlineLookupResult> {
        if (!this._enabled) {
            return { entries: [], fromCache: false, sources: [] };
        }

        const normalizedWord = word.toLowerCase().trim();
        const normalizedLanguage = normalizeLanguage(language);
        if (!normalizedWord) {
            return { entries: [], fromCache: false, sources: [] };
        }

        try {
            const cached = await db.getOnlineCache(normalizedWord, normalizedLanguage);
            if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
                const entries = cached.entries.map((e) => ({ ...e, source: 'cache' as const }));
                return { entries, fromCache: true, sources: ['cache'] };
            }
        } catch (e) {
            console.warn('[OnlineDict] Cache read failed:', e);
        }

        const compatibleProviders = PROVIDER_DEFINITIONS.filter((provider) =>
            provider.supportedLanguages.includes(normalizedLanguage)
        );

        if (compatibleProviders.length === 0) {
            return { entries: [], fromCache: false, sources: [] };
        }

        const globalAbort = new AbortController();
        const globalTimeout = setTimeout(() => globalAbort.abort(), GLOBAL_TIMEOUT_MS);

        try {
            const providerPromises = compatibleProviders.map(async (definition) => {
                try {
                    const provider = await this.loadProvider(definition);
                    const signal = AbortSignal.any
                        ? AbortSignal.any([AbortSignal.timeout(definition.timeout), globalAbort.signal])
                        : globalAbort.signal;
                    const entries = await provider.lookup(word, normalizedLanguage, signal);
                    return { provider: definition.name, entries };
                } catch {
                    return { provider: definition.name, entries: [] as DictionaryEntry[] };
                }
            });

            const results = await Promise.allSettled(providerPromises);
            const allEntries: DictionaryEntry[] = [];
            const sources: string[] = [];

            for (const result of results) {
                if (result.status === 'fulfilled' && result.value.entries.length > 0) {
                    allEntries.push(...result.value.entries);
                    sources.push(result.value.provider);
                }
            }

            for (const entry of allEntries) {
                entry.source = 'api';
            }

            // Do not cache empty results: a timeout/network failure would otherwise
            // look like "not found" for the whole TTL.
            if (allEntries.length > 0) {
                try {
                    await db.setOnlineCache(normalizedWord, normalizedLanguage, allEntries);
                } catch (e) {
                    console.warn('[OnlineDict] Cache write failed:', e);
                }
            }

            return { entries: allEntries, fromCache: false, sources };
        } finally {
            clearTimeout(globalTimeout);
        }
    }

    async cleanExpiredCache(): Promise<void> {
        try {
            await db.cleanExpiredOnlineCache(CACHE_TTL_MS);
        } catch (e) {
            console.warn('[OnlineDict] Cache cleanup failed:', e);
        }
    }

    getProviderInfo(): { name: string; languages: string[] }[] {
        return PROVIDER_DEFINITIONS.map((provider) => ({
            name: provider.name,
            languages: [...provider.supportedLanguages],
        }));
    }
}

let _onlineInstance: OnlineDictionaryService | null = null;

export function getOnlineDictionaryService(): OnlineDictionaryService {
    if (!_onlineInstance) {
        _onlineInstance = new OnlineDictionaryService();
    }
    return _onlineInstance;
}
