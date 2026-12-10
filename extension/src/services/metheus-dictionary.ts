/**
 * METHEUS DICTIONARY SERVICE
 *
 * Provides dictionary lookup and autocomplete functionality
 * using the Metheus platform API and local IndexedDB.
 */

import { SettingsProvider } from '@metheus/common/settings';
import { db } from './db/dictionary-db';
import { DictionaryDownloadService } from './dictionary-downloader';
import { getOnlineDictionaryService } from './online-dictionary';
import { traceStart } from './dictionary-trace';
import { formLemma, lookupWithForms } from './form-fallback';
import { v4 as uuidv4 } from 'uuid';
import { DictionaryStatusResponse } from '@metheus/common';

// Dictionary configuration (same as web app)
interface LanguageConfig {
    id: string;
    name: string;
    flag: string;
    dictionaryIds: string[];
    isCourse?: boolean;
}

export const SUPPORTED_LANGUAGES: Record<string, LanguageConfig> = {
    // v2 packages: `<lang>` (expert head + current entries + frequent forms) and `<lang>_wikt` (Wiktionary tail).
    en: { id: 'en', name: 'English', flag: '🇬🇧', dictionaryIds: ['en', 'en_wikt'], isCourse: true },
    es: { id: 'es', name: 'Spanish', flag: '🇪🇸', dictionaryIds: ['es', 'es_wikt'] },
    fr: { id: 'fr', name: 'French', flag: '🇫🇷', dictionaryIds: ['fr', 'fr_wikt'] },
    de: { id: 'de', name: 'German', flag: '🇩🇪', dictionaryIds: ['de', 'de_wikt'] },
    it: { id: 'it', name: 'Italian', flag: '🇮🇹', dictionaryIds: ['it', 'it_wikt'] },
    pt: { id: 'pt', name: 'Portuguese', flag: '🇵🇹', dictionaryIds: ['pt', 'pt_wikt'] },
    ja: { id: 'ja', name: 'Japanese', flag: '🇯🇵', dictionaryIds: ['ja', 'ja_wikt'] },
    zh: { id: 'zh', name: 'Chinese', flag: '🇨🇳', dictionaryIds: ['zh', 'zh_wikt'] },
    ko: { id: 'ko', name: 'Korean', flag: '🇰🇷', dictionaryIds: ['ko', 'ko_wikt'] },
    ru: { id: 'ru', name: 'Russian', flag: '🇷🇺', dictionaryIds: ['ru', 'ru_wikt'] },
};

export interface DictionaryEntry {
    word: string;
    /** BCP-47 / ISO-ish code for the entry language (e.g. 'en', 'es', 'de') */
    language?: string;
    phonetic?: string;
    partOfSpeech?: string;
    definitions: DictionaryDefinition[];
    examples?: string[];
    synonyms?: string[];
    antonyms?: string[];
    // Metadata
    cefr?: string;
    frequency?: number;
    audio?: string;
    translations?: string[];
    linguisticData?: {
        label: string;
        value: string | number;
        key: string;
    }[];
    // New fields for offline/source status
    source?: 'local' | 'api' | 'cache';
    // Allow raw fields from DB (w, d, lang, l, etc) to pass through for the Adapter
    [key: string]: any;
}

export interface DictionaryDefinition {
    meaning: string;
    example?: string;
    partOfSpeech?: string;
    examples?: {
        sentence: string;
        collocations?: string[];
    }[];
    synonyms?: string[];
    antonyms?: string[];
}

interface AutocompleteResult {
    word: string;
    score?: number;
}

interface DictionaryLookupResult {
    found: boolean;
    entry?: DictionaryEntry;
    suggestions?: string[];
    allEntries?: DictionaryEntry[]; // Multiple entries from different dictionaries
    /**
     * Only on found:false. True when the background answered from a COMPLETE installed dictionary, i.e. the miss is
     * authoritative and a content script may remember it. Absent/false when the language is missing or downloading.
     */
    missCacheable?: boolean;
}

/** chrome.storage.local key where the background persists per-language download state (see the message handler). */
export const DICTIONARY_DOWNLOAD_STATES_STORAGE_KEY = 'metheusDictionaryDownloadStates_v2';

interface DictionaryLookupOptions {
    skipBlockingOnline?: boolean;
    skipLocal?: boolean;
}

interface DictionaryLanguageStatus {
    isDownloaded: boolean;
    isDownloading: boolean;
    progress: number;
    status?: string;
}

export class MetheusDictionaryService {
    /**
     * Return supported language codes for multi-language lookup.
     */
    getSupportedLanguages(): string[] {
        return Object.keys(SUPPORTED_LANGUAGES);
    }
    private readonly _settingsProvider: SettingsProvider;
    // LRU of lookup results by "lang:word". An empty array is a remembered miss (valid for NEGATIVE_TTL_MS).
    private _cache: Map<string, DictionaryEntry[]> = new Map();
    private _negativeAt: Map<string, number> = new Map();
    private readonly _maxCacheSize = 2000;
    private static readonly NEGATIVE_TTL_MS = 60_000;
    // Identical concurrent lookups (hover + click + phrase detection) share one query / one IPC.
    private _inflight: Map<string, Promise<DictionaryLookupResult>> = new Map();
    // Warm-up promises only de-duplicate background warming; lookups NEVER wait for them.
    private _warmPromises: Map<string, Promise<void>> = new Map();

    // Cached settings to avoid storage I/O on every lookup
    private _cachedSettings: { metheusEnabled: boolean; metheusUrl?: string; metheusTargetLanguage?: string } | null =
        null;
    private _lastSettingsFetch = 0;
    private readonly _SETTINGS_TTL = 30_000; // Refresh from storage every 30s

    private async _getCachedSettings(): Promise<{
        metheusEnabled: boolean;
        metheusUrl?: string;
        metheusTargetLanguage?: string;
    }> {
        const now = Date.now();
        if (!this._cachedSettings || now - this._lastSettingsFetch > this._SETTINGS_TTL) {
            this._cachedSettings = await this._settingsProvider.get([
                'metheusEnabled',
                'metheusUrl',
                'metheusTargetLanguage',
            ]);
            this._lastSettingsFetch = now;
        }
        return this._cachedSettings;
    }

    /**
     * Warms a language in the background (opens the DB, lists chunks, migrates legacy buckets to shards).
     * Lookups do not depend on it: a hover reads one ~1k-entry shard straight from IndexedDB.
     * (It used to load the whole language into RAM, ~2 GB for English, and every lookup waited for it.)
     */
    async preloadLanguage(language: string): Promise<void> {
        // IndexedDB belongs to the extension context; a content script has nothing to warm.
        if (!this._isExtensionContext()) return;

        const normalizedLanguage = language.trim().toLowerCase();
        if (!normalizedLanguage) return;

        const existing = this._warmPromises.get(normalizedLanguage);
        if (existing) {
            await existing;
            return;
        }

        const warm = db.warmLanguage(normalizedLanguage).finally(() => {
            this._warmPromises.delete(normalizedLanguage);
        });
        this._warmPromises.set(normalizedLanguage, warm);
        await warm;
    }

    constructor(settingsProvider: SettingsProvider) {
        this._settingsProvider = settingsProvider;
        this._watchDownloadState();
    }

    private _downloadSignature = '';

    /**
     * Content scripts and extension pages keep their own result cache. The background clears its cache itself when a
     * download ends, but cannot reach them, so they watch the persisted download state: whenever a language starts,
     * queues, finishes or is deleted they drop everything (partial positives and remembered misses alike).
     */
    private _watchDownloadState(): void {
        if (this._isBackgroundContext()) return;
        try {
            const onChanged = typeof browser !== 'undefined' ? browser.storage?.onChanged : undefined;
            if (!onChanged?.addListener) return;
            onChanged.addListener((changes, area) => {
                if (area !== 'local') return;
                const change = changes[DICTIONARY_DOWNLOAD_STATES_STORAGE_KEY];
                if (!change) return;
                const states = (change.newValue ?? {}) as Record<string, { inProgress?: boolean; queued?: boolean }>;
                const signature = Object.keys(states)
                    .sort()
                    .map((lang) => `${lang}:${states[lang]?.inProgress || states[lang]?.queued ? 1 : 0}`)
                    .join('|');
                if (signature !== this._downloadSignature) {
                    this._downloadSignature = signature;
                    this.clearCache();
                }
            });
        } catch {
            // No storage events in this context: the 60 s miss TTL is the fallback.
        }
    }

    private _isExtensionContext(): boolean {
        // Robust check for Extension Context vs Content Script
        // Content Scripts have access to 'browser.runtime' but NOT 'browser.tabs'
        // Background/Popup/Options have access to 'browser.tabs'
        try {
            if (typeof browser !== 'undefined' && browser.tabs) {
                return true;
            }
            // Fallback for Service Workers or distinct contexts
            if (typeof window === 'undefined') return true;

            return (
                window.location.protocol.startsWith('chrome-extension:') ||
                window.location.protocol.startsWith('moz-extension:')
            );
        } catch (e) {
            return false;
        }
    }

    private _isBackgroundContext(): boolean {
        return typeof window === 'undefined';
    }

    /**
     * Check if dictionary service is enabled
     */
    async isEnabled(): Promise<boolean> {
        const settings = await this._settingsProvider.get(['metheusEnabled', 'metheusUserId']);

        // Dictionary is always enabled when Metheus is enabled
        if (!settings.metheusEnabled) {
            return false;
        }

        // 2. Connected to a Metheus account (the web answered the handshake)
        if (settings.metheusUserId) return true;

        // 3. Check Offline Availability (Fallback if not connected)
        // If we have ANY dictionary downloaded, we are enabled.
        const allLangs = this.getSupportedLanguages();
        for (const lang of allLangs) {
            const isDownloaded = await this.isLanguageDownloaded(lang);
            if (isDownloaded) return true;
        }

        return false;
    }

    private _cacheKey(lang: string, word: string): string {
        return `${lang}:${word.trim().toLowerCase()}`;
    }

    /** LRU read. Returns undefined on miss; [] for a (still valid) remembered miss. */
    private _readCache(key: string): DictionaryEntry[] | undefined {
        const hit = this._cache.get(key);
        if (!hit) return undefined;
        if (hit.length === 0) {
            const at = this._negativeAt.get(key) ?? 0;
            if (Date.now() - at > MetheusDictionaryService.NEGATIVE_TTL_MS) {
                this._cache.delete(key);
                this._negativeAt.delete(key);
                return undefined;
            }
        }
        // refresh recency
        this._cache.delete(key);
        this._cache.set(key, hit);
        return hit;
    }

    private _buildResult(allEntries: DictionaryEntry[], source: 'local' | 'api' = 'local'): DictionaryLookupResult {
        let combinedEntry = allEntries[0];
        for (let i = 1; i < allEntries.length; i++) {
            combinedEntry = this._combineEntries(combinedEntry, allEntries[i]);
        }
        combinedEntry.source = source;
        return { found: true, entry: combinedEntry, allEntries };
    }

    /**
     * Look up a word in the dictionary.
     *
     * Hover-path rules: results come from the per-word LRU, else from ONE shard read of the local DB.
     * Online providers are never awaited here unless the caller explicitly allows blocking AND the
     * language is not installed (skipBlockingOnline = false).
     * @param onEnrich Optional callback invoked when online enrichment arrives after local results
     */
    async lookup(
        word: string,
        language?: string,
        onEnrich?: (result: DictionaryLookupResult) => void,
        options?: DictionaryLookupOptions
    ): Promise<DictionaryLookupResult> {
        const settings = await this._getCachedSettings();

        if (!settings.metheusEnabled) {
            return { found: false };
        }

        const lang = language ?? settings.metheusTargetLanguage ?? 'en';
        const cacheKey = this._cacheKey(lang, word);

        // 1. Memory cache (also remembers recent misses)
        const cached = this._readCache(cacheKey);
        if (cached) {
            return cached.length > 0
                ? this._buildResult(cached, cached[0]?.source === 'api' ? 'api' : 'local')
                : { found: false, missCacheable: true };
        }

        // 2. Share work with an identical in-flight lookup
        const inflightKey = `${cacheKey}|${options?.skipBlockingOnline ? 1 : 0}|${options?.skipLocal ? 1 : 0}`;
        if (!onEnrich) {
            const running = this._inflight.get(inflightKey);
            if (running) return running;
        }

        const job = this._lookupUncached(word, lang, cacheKey, onEnrich, options);
        if (!onEnrich) {
            this._inflight.set(inflightKey, job);
            void job.then(
                () => this._inflight.delete(inflightKey),
                () => this._inflight.delete(inflightKey)
            );
        }
        return job;
    }

    private async _lookupUncached(
        word: string,
        lang: string,
        cacheKey: string,
        onEnrich: ((result: DictionaryLookupResult) => void) | undefined,
        options: DictionaryLookupOptions | undefined
    ): Promise<DictionaryLookupResult> {
        // Client mode (content script): the extension IndexedDB is not reachable, ask the background.
        if (!this._isExtensionContext()) {
            const end = traceStart(`lookup ipc '${word}' (${lang})`);
            try {
                const response = (await browser.runtime.sendMessage({
                    sender: 'metheus-client',
                    message: {
                        command: 'dictionary-lookup',
                        messageId: uuidv4(),
                        word,
                        language: lang,
                        skipBlockingOnline: !!options?.skipBlockingOnline,
                    },
                })) as DictionaryLookupResult | null | undefined;
                end();
                if (!response) {
                    // Handler failure: do not remember it as a miss.
                    return { found: false };
                }
                if (response.found && response.allEntries && response.allEntries.length > 0) {
                    this._addToCache(cacheKey, response.allEntries);
                } else if (!response.found && response.missCacheable) {
                    // Only an authoritative miss (complete dictionary) is remembered: a missing or still
                    // downloading language must answer again as soon as it has data.
                    this._rememberMiss(cacheKey);
                }
                return response;
            } catch (e) {
                console.error('[Dictionary] Proxy lookup failed', e);
                return { found: false };
            }
        }

        // Extension context (background / popup / side panel): query the local DB directly.
        if (!options?.skipLocal) {
            try {
                const end = traceStart(`lookup db '${word}' (${lang})`);
                // Also follows form rows ("went" -> go) and the per-language rules (see form-fallback.ts).
                const localResultsRaw = await lookupWithForms(word, lang, (w) => db.lookup(w, lang));
                end();

                if (localResultsRaw.length > 0) {
                    const allEntries = localResultsRaw.map((raw) => this._mapRawToEntry(raw, lang));
                    this._addToCache(cacheKey, allEntries);

                    // Online enrichment runs in parallel and is never awaited.
                    if (onEnrich) {
                        this._enrichWithOnline(word, lang, allEntries, cacheKey, onEnrich);
                    }
                    return this._buildResult(allEntries, 'local');
                }
            } catch (e) {
                console.error('[Dictionary] Local lookup failed', e);
            }
        }

        // Not in the local dictionary. Never block on online providers when the language is installed
        // (or the caller asked not to block); remember the miss so repeated hovers cost nothing.
        const isDownloaded = await this.isLanguageDownloaded(lang);
        if (options?.skipBlockingOnline || isDownloaded) {
            if (isDownloaded && !options?.skipLocal) {
                this._rememberMiss(cacheKey);
                return { found: false, missCacheable: true };
            }
            return { found: false };
        }

        // Blocking online fallback (only for callers that explicitly allow it and have no local dictionary).
        try {
            const onlineResult = await this._lookupOnline(word, lang);
            if (onlineResult.length > 0) {
                this._addToCache(cacheKey, onlineResult);
                return this._buildResult(onlineResult, 'api');
            }
        } catch (e) {
            console.error('[Dictionary] Online lookup failed', e);
        }

        return { found: false };
    }

    private _rememberMiss(key: string): void {
        this._addToCache(key, []);
        this._negativeAt.set(key, Date.now());
    }

    /**
     * Downloads a dictionary for offline use
     */
    async downloadLanguage(language: string, onProgress?: (p: number, s: string) => void): Promise<void> {
        // Always run download in background so it survives popup/sidepanel close.
        if (!this._isBackgroundContext()) {
            // Proxy download request
            await browser.runtime.sendMessage({
                sender: 'metheus-client',
                message: {
                    command: 'dictionary-download',
                    messageId: uuidv4(),
                    language,
                },
            });
            return;
        }

        const config = SUPPORTED_LANGUAGES[language];
        const explicitDictionaryIds = config ? config.dictionaryIds : undefined;

        try {
            await DictionaryDownloadService.downloadDictionary(
                this._settingsProvider,
                language,
                onProgress,
                explicitDictionaryIds
            );
        } finally {
            // Remembered misses from before the download must not hide the new entries.
            this.clearCache();
            db.invalidateChunkList(language);
        }
    }

    /**
     * Deletes a downloaded dictionary
     */
    async deleteLanguage(language: string): Promise<void> {
        // Always run delete in background so all UIs behave consistently.
        if (!this._isBackgroundContext()) {
            const response = (await browser.runtime.sendMessage({
                sender: 'metheus-client',
                message: {
                    command: 'dictionary-delete',
                    messageId: uuidv4(),
                    language,
                },
            })) as { success?: boolean; error?: string } | undefined;
            // El background responde { success: false } si no pudo borrar (p. ej. mientras se descarga). Antes
            // se ignoraba y los ajustes, el popup y el panel mostraban el diccionario como borrado.
            if (response && response.success === false) {
                throw new Error(response.error || 'Delete failed');
            }
            return;
        }

        await db.deleteLanguage(language);

        // Clear cache as we might have cached entries from that language
        this.clearCache();
    }

    /**
     * Checks if a language is downloaded
     */
    async isLanguageDownloaded(language: string): Promise<boolean> {
        if (!this._isBackgroundContext()) {
            const res = await browser.runtime.sendMessage({
                sender: 'metheus-client',
                message: {
                    command: 'dictionary-get-status',
                    messageId: uuidv4(),
                    language,
                },
            });
            return !!(res as DictionaryStatusResponse | undefined)?.isDownloaded;
        }
        return db.isLanguageDownloaded(language);
    }

    /**
     * Background only. Languages whose installed dictionary has another revision than the published one (every
     * install of the previous generation included). They are marked incomplete so the normal download path
     * refreshes them; what is installed keeps answering lookups meanwhile. Throws if the manifest cannot be read.
     */
    async markOutdatedLanguages(): Promise<string[]> {
        const published = await DictionaryDownloadService.publishedRevisions();
        const outdated: string[] = [];
        for (const language of Object.keys(SUPPORTED_LANGUAGES)) {
            const rev = published[language];
            const status = await db.getLanguageStatus(language);
            if (rev === undefined || !status?.isComplete || status.rev === rev) continue;
            await db.status.put({ ...status, isComplete: false });
            outdated.push(language);
        }
        if (outdated.length > 0) this.clearCache();
        return outdated;
    }

    async getLanguageStatus(language: string): Promise<DictionaryLanguageStatus> {
        if (!this._isBackgroundContext()) {
            const res = (await browser.runtime.sendMessage({
                sender: 'metheus-client',
                message: {
                    command: 'dictionary-get-status',
                    messageId: uuidv4(),
                    language,
                },
            })) as any;

            return {
                isDownloaded: !!res?.isDownloaded,
                isDownloading: !!res?.isDownloading,
                progress: typeof res?.progress === 'number' ? Math.max(0, Math.min(100, res.progress)) : 0,
                status: typeof res?.status === 'string' ? res.status : undefined,
            };
        }

        const dbStatus = await db.getLanguageStatus(language);
        const isDownloaded = !!dbStatus?.isComplete;
        const progress =
            dbStatus && dbStatus.totalChunks > 0
                ? Math.max(0, Math.min(100, Math.round((dbStatus.downloadedChunks / dbStatus.totalChunks) * 100)))
                : isDownloaded
                  ? 100
                  : 0;

        return {
            isDownloaded,
            isDownloading: false, // Background-only fallback; runtime state is tracked in DictionaryMessageHandler
            progress,
            status: isDownloaded ? 'Complete' : dbStatus ? 'Partial' : 'Not downloaded',
        };
    }

    async getAllLanguageStatuses(): Promise<Record<string, DictionaryLanguageStatus>> {
        if (!this._isBackgroundContext()) {
            try {
                const res = (await browser.runtime.sendMessage({
                    sender: 'metheus-client',
                    message: {
                        command: 'dictionary-get-all-statuses',
                        messageId: uuidv4(),
                    },
                })) as any;

                if (res && typeof res === 'object') {
                    const result: Record<string, DictionaryLanguageStatus> = {};
                    for (const [lang, status] of Object.entries(res as Record<string, any>)) {
                        result[lang] = {
                            isDownloaded: !!status?.isDownloaded,
                            isDownloading: !!status?.isDownloading,
                            progress:
                                typeof status?.progress === 'number' ? Math.max(0, Math.min(100, status.progress)) : 0,
                            status: typeof status?.status === 'string' ? status.status : undefined,
                        };
                    }
                    return result;
                }
            } catch (e) {
                console.warn('[Dictionary] Failed to get all language statuses via IPC:', e);
            }
        }

        const result: Record<string, DictionaryLanguageStatus> = {};
        for (const lang of Object.keys(SUPPORTED_LANGUAGES)) {
            result[lang] = await this.getLanguageStatus(lang);
        }
        return result;
    }

    /**
     * Combine entries from multiple dictionaries
     */
    private _combineEntries(primary: DictionaryEntry, secondary: DictionaryEntry): DictionaryEntry {
        let mergedLinguisticData = primary.linguisticData;
        if (secondary.linguisticData && secondary.linguisticData.length > 0) {
            if (!mergedLinguisticData || mergedLinguisticData.length === 0) {
                mergedLinguisticData = secondary.linguisticData;
            } else {
                const primaryKeys = new Set(mergedLinguisticData.map((d) => d.key));
                const newData = secondary.linguisticData.filter((d) => !primaryKeys.has(d.key));
                if (newData.length > 0) {
                    mergedLinguisticData = [...mergedLinguisticData, ...newData];
                }
            }
        }

        return {
            ...primary,
            cefr: primary.cefr || secondary.cefr,
            frequency: primary.frequency ?? secondary.frequency,
            phonetic: primary.phonetic || secondary.phonetic,
            audio: primary.audio || secondary.audio,
            partOfSpeech: primary.partOfSpeech || secondary.partOfSpeech,
            translations:
                primary.translations || secondary.translations
                    ? [...new Set([...(primary.translations || []), ...(secondary.translations || [])])]
                    : undefined,
            linguisticData: mergedLinguisticData,
            definitions: [...primary.definitions, ...secondary.definitions],
            examples:
                primary.examples || secondary.examples
                    ? [...new Set([...(primary.examples || []), ...(secondary.examples || [])])]
                    : undefined,
            synonyms:
                primary.synonyms || secondary.synonyms
                    ? [...new Set([...(primary.synonyms || []), ...(secondary.synonyms || [])])]
                    : undefined,
            antonyms:
                primary.antonyms || secondary.antonyms
                    ? [...new Set([...(primary.antonyms || []), ...(secondary.antonyms || [])])]
                    : undefined,
        };
    }

    /**
     * Get autocomplete suggestions for a prefix
     */
    async autocomplete(prefix: string, language?: string, limit: number = 10): Promise<AutocompleteResult[]> {
        const enabled = await this.isEnabled();
        // Fallback to simpler check: if we have local db content, autcomplete could work locally (TODO)
        // For now, only API unless we implement `db.searchPrefix`
        if (!enabled || prefix.length < 2) {
            return [];
        }

        // The server has no autocomplete endpoint (/api/dictionary/<lang>/autocomplete); nothing to ask.
        return [];
    }

    /**
     * Map raw optimized DB entry to our rich DictionaryEntry format
     */
    private _mapRawToEntry(raw: any, language: string): DictionaryEntry {
        // Handle Dexie wrapper { id, w, lang, d: entryData } vs raw entry object
        const entryData =
            raw && typeof raw === 'object' && raw.d && typeof raw.d === 'object' && !Array.isArray(raw.d) ? raw.d : raw;

        const definitions: DictionaryDefinition[] = [];
        const rawDefs = Array.isArray(entryData.d) ? entryData.d : Array.isArray(raw.d) ? raw.d : [];

        for (const d of rawDefs) {
            // Handle String defs
            if (typeof d === 'string') {
                definitions.push({
                    meaning: d,
                    examples: [],
                });
            }
            // Handle Object defs
            else if (d && typeof d === 'object') {
                const exArray = Array.isArray(d.ex) ? d.ex : Array.isArray(d.s) ? d.s : d.examples || [];
                const examples = exArray.map((ex: any) => ({
                    sentence: typeof ex === 'string' ? ex : ex.s || ex.sentence || '',
                    collocations: ex.collocations || [],
                }));

                const synList = Array.isArray(d.syn) ? d.syn : Array.isArray(d.rel?.syn) ? d.rel.syn : d.synonyms;

                const antList = Array.isArray(d.ant) ? d.ant : Array.isArray(d.rel?.ant) ? d.rel.ant : d.antonyms;

                definitions.push({
                    meaning: d.m || d.meaning || d.d || d.definition || '',
                    examples,
                    partOfSpeech: d.pos || d.p || entryData.pos || entryData.p,
                    synonyms: synList,
                    antonyms: antList,
                });
            }
        }

        const rawFrequency = entryData.f ?? entryData.freq ?? entryData.frequency ?? raw.frequency ?? raw.f;
        const parsedFrequency =
            typeof rawFrequency === 'number'
                ? rawFrequency
                : typeof rawFrequency === 'string'
                  ? (() => {
                        const match = rawFrequency.match(/-?\d+(\.\d+)?/);
                        return match ? Number(match[0]) : undefined;
                    })()
                  : undefined;

        const phonetic =
            entryData.ipa ||
            entryData.r ||
            entryData.reading ||
            entryData.py ||
            entryData.pinyin ||
            entryData.kana ||
            raw.ipa ||
            raw.r ||
            raw.phonetic;
        const cefr = entryData.lvl || entryData.l || entryData.cefr || entryData.level || raw.lvl || raw.l || raw.cefr;
        const pos = entryData.pos || entryData.p || raw.pos;
        const synonyms = Array.isArray(entryData.syn)
            ? entryData.syn
            : Array.isArray(entryData.rel?.syn)
              ? entryData.rel.syn
              : entryData.synonyms || raw.synonyms;
        const antonyms = Array.isArray(entryData.ant)
            ? entryData.ant
            : Array.isArray(entryData.rel?.ant)
              ? entryData.rel.ant
              : entryData.antonyms || raw.antonyms;

        return {
            ...entryData,
            ...raw, // Preserve all raw keys (w, d, lang, l, strk, rad, py, kana) for UI Adapter
            word: entryData.w || raw.w || raw.word || raw.entry_word,
            language,
            phonetic,
            pinyin: entryData.py || raw.py,
            kana: entryData.kana || raw.kana,
            strokes: entryData.strk || raw.strk,
            radical: entryData.rad || raw.rad,
            cefr,
            frequency:
                typeof parsedFrequency === 'number' && Number.isFinite(parsedFrequency) ? parsedFrequency : undefined,
            partOfSpeech: pos,
            synonyms,
            antonyms,
            definitions,
        };
    }

    /**
     * Fetch entries from online dictionary providers.
     */
    private async _lookupOnline(word: string, language: string): Promise<DictionaryEntry[]> {
        const onlineService = getOnlineDictionaryService();
        if (!onlineService.isEnabled) return [];

        const result = await onlineService.lookup(word, language);
        return result.entries;
    }

    /**
     * Fire-and-forget online enrichment that runs in parallel.
     * When results arrive, merges them with local entries and calls onEnrich.
     */
    private _enrichWithOnline(
        word: string,
        language: string,
        localEntries: DictionaryEntry[],
        cacheKey: string,
        onEnrich: (result: DictionaryLookupResult) => void
    ): void {
        this._lookupOnline(word, language)
            .then((onlineEntries) => {
                if (onlineEntries.length === 0) return;

                // Merge local + online
                const allEntries = [...localEntries, ...onlineEntries];

                let combinedEntry = allEntries[0];
                for (let i = 1; i < allEntries.length; i++) {
                    combinedEntry = this._combineEntries(combinedEntry, allEntries[i]);
                }
                // Keep local source marker on the combined entry since local is primary
                combinedEntry.source = 'local';

                // Update cache with merged results
                this._addToCache(cacheKey, allEntries);

                // Notify caller
                onEnrich({ found: true, entry: combinedEntry, allEntries });
            })
            .catch((e) => {
                console.warn('[Dictionary] Online enrichment failed silently:', e);
            });
    }

    private _addToCache(key: string, entries: DictionaryEntry[]): void {
        this._cache.delete(key);
        if (entries.length > 0) this._negativeAt.delete(key);
        while (this._cache.size >= this._maxCacheSize) {
            const firstKey = this._cache.keys().next().value;
            if (firstKey === undefined) break;
            this._cache.delete(firstKey);
            this._negativeAt.delete(firstKey);
        }
        this._cache.set(key, entries);
    }

    clearCache(): void {
        this._cache.clear();
        this._negativeAt.clear();
    }

    /**
     * Pre-fills the per-word cache for a batch of words (background context only).
     * With sharded storage a cold lookup is ~2 ms, so this is a cheap convenience, not a requirement.
     * In a content script it does nothing: the page-origin IndexedDB is empty, and the old implementation
     * burned hundreds of useless queries there.
     */
    async prewarmVideoWords(words: string[], language?: string): Promise<number> {
        if (!words || words.length === 0 || !this._isExtensionContext()) return 0;
        const settings = await this._getCachedSettings();
        if (!settings.metheusEnabled) return 0;
        const lang = language ?? settings.metheusTargetLanguage ?? 'en';

        const uniqueWords = Array.from(new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean)));
        const uncachedWords = uniqueWords.filter((w) => !this._cache.has(this._cacheKey(lang, w))).slice(0, 250);

        let prewarmed = 0;
        try {
            for (let i = 0; i < uncachedWords.length; i += 16) {
                const batch = uncachedWords.slice(i, i + 16);
                const results = await Promise.all(
                    batch.map((w) => lookupWithForms(w, lang, (candidate) => db.lookup(candidate, lang)))
                );
                results.forEach((raw, index) => {
                    if (raw.length > 0) {
                        this._addToCache(
                            this._cacheKey(lang, batch[index]),
                            raw.map((r) => this._mapRawToEntry(r, lang))
                        );
                        prewarmed++;
                    }
                });
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        } catch (e) {
            console.warn('[Dictionary] Prewarm batch completed partially:', e);
        }

        return prewarmed;
    }

    /**
     * Lema de cada palabra que es forma de otra (`formLemma`), o null si no lo es. Devuelve null entero si el
     * diccionario del idioma no está instalado, para que quien pregunta no recuerde esos null.
     */
    async lemmasOf(words: string[], language: string): Promise<Record<string, string | null> | null> {
        if (!this._isExtensionContext()) {
            try {
                const res = await browser.runtime.sendMessage({
                    sender: 'metheus-client',
                    message: { command: 'dictionary-lemmas', messageId: uuidv4(), words, language },
                });
                return res && typeof res === 'object' ? (res as Record<string, string | null>) : null;
            } catch {
                return null;
            }
        }
        if (!(await this.isLanguageDownloaded(language))) return null;
        const out: Record<string, string | null> = {};
        for (const word of words.slice(0, 500)) {
            try {
                out[word] = formLemma(word, await db.lookup(word, language));
            } catch {
                out[word] = null;
            }
        }
        return out;
    }

    getCacheStats(): { size: number; maxSize: number } {
        return {
            size: this._cache.size,
            maxSize: this._maxCacheSize,
        };
    }
}

let _instance: MetheusDictionaryService | null = null;
export function getMetheusDictionaryService(settingsProvider: SettingsProvider): MetheusDictionaryService {
    if (!_instance) {
        _instance = new MetheusDictionaryService(settingsProvider);
    }
    return _instance;
}
