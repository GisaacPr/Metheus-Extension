/**
 * METHEUS SYNC SERVICE
 *
 * Handles synchronization of known words and vocabulary data
 * between the extension and the Metheus platform.
 */

import { SettingsProvider } from '@metheus/common/settings';
import { isCardChannelOrigin, isLocalCardChannelAllowed, metheusTabUrlPatterns } from './trusted-origin';
import {
    buildWordKey,
    isKnownWordStatus,
    splitWordKey,
    stampPushAccount,
    wordEntryKey,
    type WordEntry,
    type WordSource,
} from '@metheus/common/contracts';
import { applyWordsDelta, applyWordsSnapshot } from './word-replica';
import { accentFoldedKey, AccentIndexedMap } from './accent-keys';
import {
    applyVocabularyPartChange,
    countStoredWords,
    LEGACY_PENDING_KEY,
    LEGACY_VOCABULARY_KEY,
    readStoredVocabulary,
    VOCAB_STORAGE_KEYS,
    vocabularyPartChanges,
    vocabularyStorageItems,
} from './vocab-storage';

export type WordStatus = 0 | 1 | 2 | 3 | 4 | 5;

export const WordStatusLabels: Record<WordStatus, string> = {
    0: 'unknown',
    1: 'learning',
    2: 'familiar',
    3: 'almost-known',
    4: 'almost-known',
    5: 'known',
};

export interface KnownWord {
    word: string;
    language: string;
    status: WordStatus;
    lastSeen?: number;
    encounters?: number;
    /** ms of the last change (strictly increasing in this extension). Per word, the newest rev wins. */
    rev?: number;
    /** Where it was first mined (site, title, sentence). Only on the change that mines it; the web keeps the first. */
    source?: WordSource;
}

interface SyncStatus {
    lastSyncTimestamp: number;
    pendingChanges: number;
    isOnline: boolean;
}

interface SyncResult {
    success: boolean;
    itemsSynced: number;
    errors?: string[];
}

/**
 * What the filter decides for one tab: `false` = skip it, `true` = send the payload as it is, `{ accountId }` = send it
 * stamped with the account of that tab's handshake (live words and settings, so the web can tell them apart from the
 * pushes of another account in the milliseconds after a switch).
 */
export type BroadcastTabDecision = boolean | { accountId: string };

/** Decides whether `tab` may receive `data` (the payload of the push, undefined for a bare "new data" signal). */
type BroadcastTabFilter = (
    tab: { id?: number; url?: string },
    data: unknown
) => Promise<BroadcastTabDecision> | BroadcastTabDecision;

interface ExtensionStats {
    streak: number;
    /**
     * Study day ('YYYY-MM-DD') of the last day the streak counts. Like the web (`lib/study/streak.ts`), the streak is
     * alive while that day is today or yesterday; before, the pill kept showing a streak broken days ago. Missing in
     * stats stored by older versions: the day of `lastUpdated` stands in.
     */
    streakDay?: string;
    dailyGoalCurrent: number;
    dailyGoalTotal: number;
    totalKnownWords: number;
    lastUpdated: number;
}

interface MetheusBridgeConfig {
    decks?: { id: string; name: string }[];
    noteTypes?: { id: string; name: string }[];
    nativeLanguage?: string;
    targetLanguage?: string;
    miningDeckId?: string;
    interfaceLanguage?: string;
    knownWords?: KnownWord[] | Record<string, KnownWord>;
    vocabularyCache?: KnownWord[] | Record<string, KnownWord>;
    vocabulary?: KnownWord[] | Record<string, KnownWord>;
}

/**
 * Study day, as the web defines it (`studyDay.ts`): it changes at 04:00 LOCAL time. The keys used to be UTC dates
 * (`toISOString()`), so in the Americas the daily counter started again in the evening and two consecutive local days
 * could be two UTC days apart (the streak went back to 1).
 */
const STUDY_DAY_ROLLOVER_MS = 4 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' of the study day `offsetDays` away from the one that contains `now` (day arithmetic, DST-safe). */
const studyDayKey = (offsetDays = 0, now: number = Date.now()): string => {
    const base = new Date(now);
    // Local wall-clock reading expressed as a UTC instant, shifted back by the rollover (same as the web).
    const wallClock = Date.UTC(
        base.getFullYear(),
        base.getMonth(),
        base.getDate(),
        base.getHours(),
        base.getMinutes(),
        base.getSeconds(),
        base.getMilliseconds()
    );
    const day = Math.floor((wallClock - STUDY_DAY_ROLLOVER_MS) / DAY_MS) + offsetDays;
    return new Date(day * DAY_MS).toISOString().slice(0, 10);
};

const STUDY_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULT_STATS: ExtensionStats = {
    streak: 0,
    dailyGoalCurrent: 0,
    dailyGoalTotal: 20,
    totalKnownWords: 0,
    lastUpdated: 0,
};

/**
 * The stats as of today: `dailyGoalCurrent` is 0 once the study day of `lastUpdated` is over, and the streak is 0 once
 * its last day is older than yesterday (the web's rule, same 04:00 study day).
 */
const statsOfToday = (stored: ExtensionStats, now: number = Date.now()): ExtensionStats => {
    const stats = { ...stored };
    if (stats.lastUpdated > 0 && studyDayKey(0, stats.lastUpdated) !== studyDayKey(0, now)) {
        stats.dailyGoalCurrent = 0;
    }
    const streakDay = stats.streakDay ?? (stats.lastUpdated > 0 ? studyDayKey(0, stats.lastUpdated) : undefined);
    if (streakDay === undefined || streakDay < studyDayKey(-1, now)) {
        stats.streak = 0;
    }
    if (streakDay !== undefined) {
        stats.streakDay = streakDay;
    }
    return stats;
};

/**
 * What the pill shows (streak, mined today, known words of `language`), read straight from storage. The pill is an
 * extension frame on every page the extension paints: a MetheusSyncService there loaded the whole replica (~6 MB and
 * several MB of heap with 50,000 words) in each tab, only to count. The words are counted only when the web never sent
 * its own total and the caller has no count of its own (`localKnownWords`, kept current with `storedWordsCountChange`).
 */
export const readPillStats = async (
    storage: { get: (keys: string[]) => Promise<Record<string, any>> },
    language: string,
    localKnownWords?: number
): Promise<{ streak: number; dailyMined: number; knownWords: number; knownFromWeb: boolean }> => {
    const { ln_stats } = await storage.get(['ln_stats']);
    const stats = statsOfToday({ ...DEFAULT_STATS, ...(ln_stats ?? {}) });
    const knownFromWeb = stats.totalKnownWords > 0;
    const knownWords = knownFromWeb
        ? stats.totalKnownWords
        : (localKnownWords ?? countStoredWords(await storage.get(VOCAB_STORAGE_KEYS), language, isKnownWordStatus));
    return { streak: stats.streak || 0, dailyMined: stats.dailyGoalCurrent || 0, knownWords, knownFromWeb };
};

const SUPPORTED_NOTE_TYPES = new Set(['STANDARD']);
const DEFAULT_NOTE_TYPES = [{ id: 'STANDARD', name: 'Standard' }];

export class MetheusSyncService {
    private readonly _settingsProvider: SettingsProvider;
    private _syncInProgress: boolean = false;
    private _lastSyncTimestamp: number = 0;
    private _pendingWords: Map<string, KnownWord> = new Map();
    private _initPromise: Promise<void> | null = null;
    // Version of the web's word replica held here (A04 stage 4); undefined until a snapshot arrived.
    private _wordsVersion: number | undefined;
    private _lastRev = 0;

    // Config cache (received from Web App via bridge)
    private _cachedDecks: { id: string; name: string }[] = [{ id: 'default', name: 'Default' }];
    private _cachedNoteTypes: { id: string; name: string }[] = [...DEFAULT_NOTE_TYPES];
    private _cachedNativeLanguage: string = 'es';
    private _cachedTargetLanguage: string = 'en';
    private _cachedMiningDeckId: string = '';
    private _cachedInterfaceLanguage: string = 'en';

    // Stats Cache
    private _stats: ExtensionStats = { ...DEFAULT_STATS };

    // Daily Mining Tracking
    // "Minadas hoy" como la web (stats.service getSidebarStats): palabras distintas (idioma:palabra, todos los idiomas)
    // que hoy pasaron de nueva o ignorada a un estado de aprendizaje. Las tarjetas no suman por sí solas.
    // `_dailyMinedWords`: clave -> cuándo. `_dailyWebBase`: lo último que contó la web hoy y cuándo lo mandó.
    private _dailyMinedKey: string = '';
    private _dailyMinedWords: Record<string, number> = {};
    private _dailyWebBase: { count: number; at: number } | null = null;

    // Local cache of known words for quick lookups
    // Sabe qué claves inglesas con acentos (las de la web) equivalen a una sin ellos (las de aquí): `_equivalentKey`.
    private _knownWordsCache: AccentIndexedMap<KnownWord> = new AccentIndexedMap();
    private _cacheLoaded: boolean = false;
    /** Storage holds the replica in parts (vocab-storage.ts); until then the next write is a full one (migration). */
    private _storedInParts = false;
    /**
     * Content scripts: the replica follows storage.onChanged part by part (see `_applyStoredChanges`), so once loaded it
     * is current and `reloadLocalCache` has nothing to read. `_replicaLoaded`: the last full read succeeded.
     */
    private _followsStorage = false;
    private _replicaLoaded = false;
    /** Count of storage changes applied, to notice one that lands while a full read is in flight. */
    private _storedChangesApplied = 0;
    /**
     * Content scripts only: word changes made here that the background has not confirmed yet (null = removed). The
     * background is the only writer of the replica in storage; until it confirms, these are laid over every reload so a
     * pending change is not repainted as "unknown".
     */
    private _localOps: Map<string, KnownWord | null> = new Map();
    private _temporarilyMutedTabIds: Map<number, number> = new Map();
    /** Decides per tab whether a push may reach it (set by the background: only tabs signed in with the right account). */
    private _broadcastTabFilter?: BroadcastTabFilter;

    constructor(settingsProvider: SettingsProvider) {
        this._settingsProvider = settingsProvider;
        // Before the first read: a change stored while it is in flight is then seen (and the read repeated).
        this._followStoredVocabulary();
        // Start loading cache immediately and store the promise
        this._initPromise = this._initCache();
    }

    /**
     * Wait for the initial cache load to complete
     */
    async waitForCache(): Promise<void> {
        if (this._initPromise) {
            await this._initPromise;
        }
    }

    private _isExtensionContext(): boolean {
        // Robust check for Extension Context vs Content Script
        // Content Scripts have access to 'browser.runtime' but NOT 'browser.tabs'
        // Background/Popup/Options have access to 'browser.tabs'
        try {
            // @ts-ignore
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

    /**
     * An extension page (popup, side panel, settings) and not the background. Those pages have the tabs API, so
     * `_isExtensionContext` holds there too, but they must not write the vocabulary: the background is the only writer
     * and never re-reads storage, so a word stored by the side panel was missing from its copy, from the backpack it
     * hands the web, and from its next write of that part.
     */
    private _isExtensionPage(): boolean {
        try {
            // MV3 service worker: the background.
            if (typeof window === 'undefined') return false;
            const { protocol, pathname } = window.location;
            if (protocol !== 'chrome-extension:' && protocol !== 'moz-extension:') return false;
            // Firefox MV2: the background runs in a generated page.
            if (pathname?.includes('_generated_background_page')) return false;
            // @ts-ignore - browser is global in WebExtensions
            const backgroundPage = browser.extension?.getBackgroundPage?.();
            return backgroundPage !== window;
        } catch {
            return false;
        }
    }

    /** The context that writes the vocabulary, the backpack and the stats: the background. */
    private _isWriter(): boolean {
        return this._isExtensionContext() && !this._isExtensionPage();
    }

    /**
     * Initialize cache from persistent storage
     */
    private async _initCache(): Promise<void> {
        if (this._cacheLoaded) return;

        await this._loadFromStorage();
    }

    /**
     * Reads the persisted state and swaps it in as a whole: the in-memory replica is never empty or half-filled while
     * the read is in flight (colorizing and the dictionary popup read it synchronously at any time), and a failed read
     * keeps what is already in memory.
     */
    private async _loadFromStorage(): Promise<void> {
        try {
            // Load from browser storage (persistent across reloads). A change applied while the read was in flight may
            // be newer than what it returned: read again (a few times at most).
            let res: Record<string, any> = {};
            for (let attempt = 0; attempt < 3; attempt++) {
                const appliedBefore = this._storedChangesApplied;
                res = await this._readStoredState();
                if (this._storedChangesApplied === appliedBefore) break;
            }
            const stored = readStoredVocabulary(res);

            if (res.ln_stats) {
                this._stats = res.ln_stats as ExtensionStats;
            }
            const lastSync = res.ln_last_sync_ts as number;
            this._wordsVersion = typeof res.ln_words_version === 'number' ? res.ln_words_version : undefined;

            const words = stored.words;
            if (words.size > 0) {
                console.log(`[LN Sync] Restored ${words.size} words from persistent storage`);
            }

            if (lastSync) {
                this._lastSyncTimestamp = lastSync as number;
            }

            const pendingWords = stored.pending;

            // What this context changed and has not written yet is newer than what storage holds.
            for (const [key, word] of this._localOps) {
                if (word) {
                    words.set(key, word);
                    pendingWords.set(key, word);
                } else {
                    words.delete(key);
                    pendingWords.delete(key);
                }
            }

            this._knownWordsCache = new AccentIndexedMap(words);
            this._pendingWords = pendingWords;
            this._storedInParts = stored.sharded;
            this._replicaLoaded = true;

            // Restore cached config (decks, noteTypes from Web App)
            if (res.ln_cached_decks) {
                this._cachedDecks = res.ln_cached_decks as { id: string; name: string }[];
            }
            if (res.ln_cached_note_types) {
                this._cachedNoteTypes = res.ln_cached_note_types as { id: string; name: string }[];
            }
            if (typeof res.ln_cached_native_language === 'string') {
                this._cachedNativeLanguage = res.ln_cached_native_language;
            }
            if (typeof res.ln_cached_target_language === 'string') {
                this._cachedTargetLanguage = res.ln_cached_target_language;
            }
            if (typeof res.ln_cached_mining_deck_id === 'string') {
                this._cachedMiningDeckId = res.ln_cached_mining_deck_id;
            }
            if (typeof res.ln_cached_interface_language === 'string') {
                this._cachedInterfaceLanguage = res.ln_cached_interface_language;
            }

            this._cacheLoaded = true;
        } catch (error) {
            console.error('[LN Sync] Failed to init cache:', error);
            this._cacheLoaded = true; // Still mark as loaded to attempt fresh load
        }

        // Initialize daily count
        await this._refreshDailyCount();
    }

    private _readStoredState(): Promise<Record<string, any>> {
        // @ts-ignore - browser is global in WebExtensions
        return browser.storage.local.get([
            ...VOCAB_STORAGE_KEYS,
            'ln_last_sync_ts',
            'ln_words_version',
            'ln_stats',
            'ln_cached_decks',
            'ln_cached_note_types',
            'ln_cached_native_language',
            'ln_cached_target_language',
            'ln_cached_mining_deck_id',
            'ln_cached_interface_language',
        ]);
    }

    /**
     * Content scripts keep their replica current from storage.onChanged instead of re-reading it whole: with 50,000
     * words a full read is ~6 MB, and every video frame did one per web delta and two per YouTube navigation. The
     * background (the only writer) and extension pages read as before.
     */
    private _followStoredVocabulary(): void {
        if (this._isWriter()) return;
        try {
            const onChanged = (globalThis as any).browser?.storage?.onChanged;
            if (!onChanged?.addListener) return;
            onChanged.addListener((changes: Record<string, any>, area: string) => {
                if (area === 'local') this._applyStoredChanges(changes);
            });
            this._followsStorage = true;
        } catch {
            // No listener: reloadLocalCache reads storage every time, as before.
        }
    }

    private _applyStoredChanges(changes: Record<string, any>): void {
        const parts = vocabularyPartChanges(changes);
        if (!parts) {
            // Layout switch (migration) or the old single keys: read everything.
            void this.reloadLocalCache(true).catch(() => undefined);
            return;
        }
        const versionChanged = 'ln_words_version' in changes;
        const syncChanged = 'ln_last_sync_ts' in changes;
        if (parts.words.length === 0 && parts.pending.length === 0 && !versionChanged && !syncChanged) return;

        this._storedChangesApplied++;
        for (const change of parts.words) applyVocabularyPartChange(this._knownWordsCache, change);
        for (const change of parts.pending) applyVocabularyPartChange(this._pendingWords, change);
        if (versionChanged) {
            const version = changes.ln_words_version.newValue;
            this._wordsVersion = typeof version === 'number' ? version : undefined;
        }
        if (syncChanged && typeof changes.ln_last_sync_ts.newValue === 'number') {
            this._lastSyncTimestamp = changes.ln_last_sync_ts.newValue;
        }
        // What this context changed and the background has not confirmed yet is newer than what storage holds.
        for (const [key, word] of this._localOps) {
            if (word) {
                this._knownWordsCache.set(key, word);
                this._pendingWords.set(key, word);
            } else {
                this._knownWordsCache.delete(key);
                this._pendingWords.delete(key);
            }
        }
    }

    /**
     * Load known words for a language.
     * Previously fetched from a server API (which never existed).
     * Now simply ensures the local storage cache is loaded.
     */
    async loadKnownWords(_language?: string): Promise<void> {
        await this._initCache();
    }

    /**
     * storage.session where it exists. Firefox MV2 (the desktop build) has none: the day counter then lives in
     * storage.local, otherwise it would silently restart from 0 every time (the old code threw into a catch).
     */
    private _sessionArea(): { get: (key: string) => Promise<any>; set: (items: Record<string, any>) => Promise<void> } {
        const session = (globalThis as any).chrome?.storage?.session ?? (globalThis as any).browser?.storage?.session;
        return session ?? (globalThis as any).browser.storage.local;
    }

    private async _refreshDailyCount() {
        const key = `ln_daily_mined_words_${this._todayDateKey()}`;
        if (this._dailyMinedKey !== key) {
            this._dailyMinedKey = key;
            this._dailyMinedWords = {};
            this._dailyWebBase = null;
        }
        try {
            const stored = (await this._sessionArea().get(key))?.[key];
            if (stored && typeof stored === 'object') {
                if (stored.words && typeof stored.words === 'object') this._dailyMinedWords = stored.words;
                if (stored.web && typeof stored.web.count === 'number') this._dailyWebBase = stored.web;
            }
        } catch {
            // Keep in-memory value
        }
    }

    private async _saveDailyCount() {
        try {
            await this._sessionArea().set({
                [this._dailyMinedKey]: { words: this._dailyMinedWords, web: this._dailyWebBase },
            });
        } catch {
            // Ignore storage errors
        }
        await this.updateStats({ dailyGoalCurrent: this.getDailyMinedCount() });
    }

    /** What the web counted when it last told us, plus what was mined here since. Before that, what was mined here. */
    getDailyMinedCount(): number {
        const times = Object.values(this._dailyMinedWords);
        const base = this._dailyWebBase;
        return base ? base.count + times.filter((t) => t > base.at).length : times.length;
    }

    private async _ensureToday() {
        await this.waitForCache(); // worker MV3 recien despertado: la carga inicial pisaria contador y stats
        // A worker kept alive past midnight still holds yesterday's key and count.
        if (this._dailyMinedKey !== `ln_daily_mined_words_${this._todayDateKey()}`) {
            await this._refreshDailyCount();
        }
    }

    /** A word left new/ignored for a learning status (`buildWordKey` key). Counted once a day, like the web. */
    async recordMinedWord(key: string) {
        await this._ensureToday();
        if (!(key in this._dailyMinedWords)) {
            this._dailyMinedWords[key] = Date.now();
            await this._saveDailyCount();
        }
        await this._markDailyActivity();
    }

    /**
     * A card was mined. It does not count for the streak by itself: the web counts a day with a review, a lesson,
     * immersion or a mined word (`lib/study/streak.ts`), and the word the card marks (if any) already counted.
     */
    async recordMiningActivity() {
        await this._ensureToday();
    }

    /** Stats pushed by the web (METHEUS_UPDATE_STATS): its day count becomes the base, not a replacement. */
    async applyWebStats(stats: Partial<ExtensionStats>) {
        const { dailyGoalCurrent, streakDay: webStreakDay, ...rest } = stats ?? {};
        await this._ensureToday();
        if (typeof rest.streak === 'number' && Number.isFinite(rest.streak)) {
            const today = this._todayDateKey();
            let streak = Math.max(0, Math.floor(rest.streak));
            // The last study day of the web's streak, when it sends one; otherwise the streak is current today (alive
            // means its last day is today or yesterday) and is anchored to today.
            let streakDay =
                typeof webStreakDay === 'string' && STUDY_DAY_KEY.test(webStreakDay) && webStreakDay <= today
                    ? webStreakDay
                    : today;
            // A word mined here today that the web has not counted yet: today continues the web's streak.
            const local = this._statsOfToday();
            if (streakDay === this._yesterdayDateKey() && streak > 0 && local.streakDay === today && local.streak > 0) {
                streak += 1;
                streakDay = today;
            }
            await this.updateStats({ ...rest, streak, streakDay });
        } else {
            const { streak: _invalid, ...others } = rest;
            await this.updateStats(others);
        }
        if (typeof dailyGoalCurrent === 'number' && Number.isFinite(dailyGoalCurrent)) {
            this._dailyWebBase = { count: Math.max(0, Math.floor(dailyGoalCurrent)), at: Date.now() };
            await this._saveDailyCount();
        }
    }

    // Same day as the web's study day (Metheus src/lib/study/studyDay.ts): local date, changing at 4:00. The UTC date
    // made the extension, the pill and the web count different days in the evening (2026-11-19).
    private _todayDateKey(): string {
        return studyDayKey();
    }

    private _yesterdayDateKey(): string {
        return studyDayKey(-1);
    }

    /** A word was mined today: today counts for the streak (once), continuing it if its last day was yesterday. */
    private async _markDailyActivity(): Promise<void> {
        const today = this._todayDateKey();
        const { streak, streakDay } = this._statsOfToday();
        if (streakDay === today && streak > 0) {
            return;
        }

        const nextStreak = streakDay === this._yesterdayDateKey() && streak > 0 ? streak + 1 : 1;
        await this.updateStats({ streak: nextStreak, streakDay: today });
    }

    /**
     * Remove a word from cache (used for delete sync)
     * E-L4 FIX: Accept optional language to only remove for specific language
     */
    async removeCachedWord(word: string, language?: string): Promise<void> {
        await this.waitForCache(); // sin esto la carga inicial reemplaza el cache y se persiste uno vacio
        const lowerWord = word.toLowerCase();
        const removed: string[] = [];
        if (language) {
            // Remove only for the specified language, with the same word stored with or without accents (English:
            // the web deletes "café" and this side holds "cafe").
            const key = buildWordKey(language, word);
            for (let k: string | undefined = key; k; k = this._accentEquivalentKey(key)) {
                this._knownWordsCache.delete(k);
                this._pendingWords.delete(k);
                this._noteLocalChange(k, null);
                removed.push(k);
            }
        } else {
            // Fallback: remove from all languages (backward compat)
            for (const key of [...this._knownWordsCache.keys()]) {
                if (key.endsWith(`:${lowerWord}`)) {
                    this._knownWordsCache.delete(key);
                    this._pendingWords.delete(key);
                    this._noteLocalChange(key, null);
                    removed.push(key);
                }
            }
        }
        await this._persistCache(removed);
    }

    /**
     * Get current cached stats
     */
    getStats(): ExtensionStats {
        return this._statsOfToday();
    }

    /**
     * `dailyGoalCurrent` belongs to the study day of `lastUpdated` (it is written with every update: by the web's
     * METHEUS_UPDATE_STATS and by each word mined here). On a later day nothing was mined yet: without this the pill
     * kept showing yesterday's "mined today" until the first word of the day.
     */
    private _statsOfToday(): ExtensionStats {
        return statsOfToday(this._stats);
    }

    /**
     * Update stats from Web App and persist
     */
    async updateStats(newStats: Partial<ExtensionStats>): Promise<void> {
        await this.waitForCache(); // la carga inicial pisaria _stats con lo guardado y se perderia este cambio
        this._stats = { ...this._statsOfToday(), ...newStats, lastUpdated: Date.now() };

        // Persist to storage
        // @ts-ignore
        if (typeof browser !== 'undefined' && browser.storage) {
            await browser.storage.local.set({ ln_stats: this._stats });
        }
    }

    /**
     * Save cache to persistent storage. `changedKeys`: the word keys changed (in the replica or the backpack) since the
     * last write; only their parts are rewritten. Omitted: everything is rewritten.
     */
    private async _persistCache(changedKeys?: Iterable<string>): Promise<void> {
        if (!this._isWriter()) {
            // The background is the ONLY writer of the vocabulary, the backpack and the replica version: a content
            // script's change reaches it through METHEUS_UPDATE_WORD_STATUS (see `updateWordStatus`). A read-modify-
            // write from here can interleave with a snapshot the background is storing and would revert it.
            return;
        }

        try {
            const full = changedKeys === undefined || !this._storedInParts;
            // @ts-ignore - browser is global
            await browser.storage.local.set({
                ...vocabularyStorageItems(this._knownWordsCache, this._pendingWords, full ? undefined : changedKeys),
                ln_last_sync_ts: this._lastSyncTimestamp,
                ln_words_version: this._wordsVersion ?? null,
            });
            if (full) {
                this._storedInParts = true;
                // @ts-ignore - browser is global
                await browser.storage.local.remove([LEGACY_VOCABULARY_KEY, LEGACY_PENDING_KEY]);
            }
        } catch (error) {
            console.error('[LN Sync] Failed to persist cache:', error);
        }
    }

    private _noteLocalChange(key: string, word: KnownWord | null): void {
        if (!this._isWriter()) {
            this._localOps.set(key, word);
        }
    }

    /**
     * Get authorization headers for API calls
     * @deprecated Dead code — no API routes exist. Kept temporarily for reference.
     */
    // REMOVED: _getAuthHeaders() — extension no longer uses API calls
    // REMOVED: _getApiUrl() — extension no longer constructs API URLs

    /**
     * Check if Metheus integration is enabled and configured.
     * With the mochila pattern, we only need the feature toggle — no API keys needed.
     */
    async isEnabled(): Promise<boolean> {
        const settings = await this._settingsProvider.get(['metheusEnabled', 'metheusSyncKnownWords']);

        // Simplified: mochila doesn't need API keys, just enabled + sync toggle
        return !!settings.metheusEnabled && !!settings.metheusSyncKnownWords;
    }

    /**
     * Get the status of a word (known, learning, etc.)
     */
    async getWordStatus(word: string, language: string): Promise<WordStatus | null> {
        const key = buildWordKey(language, word);

        // Check local cache first
        const cached = this._cachedWord(key);
        if (cached) {
            return cached.status;
        }

        console.log(
            `[LN Sync] Cache MISS ${key}. CacheSize: ${this._knownWordsCache.size}. Loaded: ${this._cacheLoaded}`
        );

        // If cache not loaded, wait for init to complete
        if (!this._cacheLoaded) {
            await this._initCache();
        }

        return this._cachedWord(key)?.status ?? null;
    }

    /**
     * Get word status synchronously from cache
     */
    getWordStatusSync(word: string, language: string): WordStatus | null {
        return this._cachedWord(buildWordKey(language, word))?.status ?? null;
    }

    /** Known words of a language in the cache (one pass over it: callers keep the result). */
    countKnownWordsSync(language: string): number {
        const prefix = buildWordKey(language, '');
        let known = 0;
        for (const [key, word] of this._knownWordsCache) {
            if (key.startsWith(prefix) && isKnownWordStatus(word.status)) known++;
        }
        return known;
    }

    /**
     * Entrada del caché para la clave tal cual o, si no está, con el otro apóstrofo: los subtítulos de Netflix
     * escriben "don't" y el vocabulario suele traer "don’t" (tipográfico). En inglés, también la misma palabra con
     * o sin acentos (`_accentEquivalentKey`). Las claves guardadas no cambian.
     */
    private _cachedWord(key: string): KnownWord | undefined {
        const exact = this._knownWordsCache.get(key);
        if (exact) return exact;
        const other = /['’]/.test(key) ? (key.includes('’') ? key.replace(/’/g, "'") : key.replace(/'/g, '’')) : null;
        const swapped = other ? this._knownWordsCache.get(other) : undefined;
        if (swapped) return swapped;
        const equivalent = this._accentEquivalentKey(key) ?? (other ? this._accentEquivalentKey(other) : undefined);
        return equivalent ? this._knownWordsCache.get(equivalent) : undefined;
    }

    /**
     * Otra clave guardada con la misma palabra inglesa con o sin acentos: aquí se guarda "en:cafe"
     * (`normalizeWord`) y la web "en:café". Sin esto una palabra marcada en un lado era desconocida en el otro.
     * La forma sin acentos se busca directo; las formas con acentos, en el índice del caché (sin recorrerlo).
     */
    private _accentEquivalentKey(key: string): string | undefined {
        const folded = accentFoldedKey(key);
        if (folded && this._knownWordsCache.has(folded)) return folded;
        for (const candidate of this._knownWordsCache.accentedKeysOf(folded ?? key)) {
            if (candidate !== key) return candidate;
        }
        return undefined;
    }

    /**
     * Clave en la que se escribe un cambio de `word`: la que ya está guardada si la palabra existe con o sin acentos
     * (inglés), para no dejar dos ("en:cafe" y "en:café") que la web después juntaría o duplicaría.
     */
    private _storedKeyFor(language: string, word: string): { key: string; word: string } {
        const key = buildWordKey(language, word);
        if (this._knownWordsCache.has(key)) return { key, word };
        const equivalent = this._accentEquivalentKey(key);
        const stored = equivalent ? splitWordKey(equivalent) : undefined;
        return equivalent && stored ? { key: equivalent, word: stored.word } : { key, word };
    }

    /**
     * The background stored a word change and announced it to the tabs (`metheus-word-status-updated`, sent after the
     * write): mirror it in this context's replica instead of re-reading the whole vocabulary from storage for one word.
     * A change made in this context and not confirmed yet is newer and stays.
     */
    applyBackgroundWordStatus(word: string, language: string, status: WordStatus): void {
        const { key, word: storedWord } = this._storedKeyFor(language, word);
        if (this._localOps.has(key)) return;
        const previous = this._knownWordsCache.get(key);
        this._knownWordsCache.set(key, { ...previous, word: storedWord.toLowerCase(), language, status });
    }

    /**
     * Update the status of a word
     */
    async updateWordStatus(
        word: string,
        language: string,
        status: WordStatus,
        encounters?: number,
        source?: WordSource
    ): Promise<void> {
        // 1. ALWAYS UPDATE LOCAL CACHE (Optimistic UI)
        // This ensures the Content Script (Video) paints the new color immediately
        // regardless of whether the Background script receives the message.
        // The word as already stored, with or without accents (English): "cafe" from a subtitle updates the web's
        // "café" instead of adding a second word.
        const stored = this._storedKeyFor(language, word);
        const key = stored.key;
        word = stored.word;

        // Calculate old status for daily count
        const oldStatus = this._knownWordsCache.get(key)?.status ?? 0;

        const currentEncounters = encounters ?? (this._knownWordsCache.get(key)?.encounters ?? 0) + 1;

        // The source travels only while the word is being mined; a change still waiting for the web keeps it.
        const minedNow = (oldStatus === 0 || (oldStatus as number) === 99) && status > 0 && status < 99;
        const wordSource = (minedNow ? source : undefined) ?? this._pendingWords.get(key)?.source;

        const knownWord: KnownWord = {
            word: word.toLowerCase(),
            language,
            status,
            lastSeen: Date.now(),
            encounters: currentEncounters,
            rev: this._nextRev(),
            ...(wordSource ? { source: wordSource } : {}),
        };

        // Update memory
        this._knownWordsCache.set(key, knownWord);
        this._pendingWords.set(key, knownWord);
        this._noteLocalChange(key, knownWord);

        // Daily Count Logic. Background only, like the vocabulary: it repeats this when the change is proxied to it
        // (below), and a content script would write the stats and the streak it read when its tab loaded over the
        // current ones (a tab open since the day before yesterday reset the streak to 1).
        if (this._isWriter()) {
            // Only mining counts for the streak, like the web: changing a word already mined does not.
            if (minedNow) {
                await this.recordMinedWord(key);
            }
        }

        // Persist to Shared Storage (storage.local)
        await this._persistCache([key]);

        // 2. CONTEXT-AWARE SYNC
        if (!this._isWriter()) {
            // CASE A: CONTENT SCRIPT OR EXTENSION PAGE (CLIENT)
            // We cannot Broadcast or Sync to Server directly (Permissions/CORS restrictions).
            // We must ask the Background Script to do it.
            console.log(`[LN Sync] Proxying updateWordStatus for '${word}' to Background`);
            try {
                const response = await browser.runtime.sendMessage({
                    type: 'METHEUS_UPDATE_WORD_STATUS',
                    word,
                    language,
                    status,
                    encounters: currentEncounters,
                    source: wordSource,
                });
                // The background applied and stored it: storage is the truth again.
                if (response?.success !== false && this._localOps.get(key) === knownWord) {
                    this._localOps.delete(key);
                }
            } catch (e) {
                console.error('[LN Sync] Failed to proxy updateWordStatus', e);
            }
        } else {
            // CASE B: BACKGROUND SCRIPT (SERVER)
            // We are the master. Broadcast to Web App and Sync to API.

            // Broadcast update to any open Web App tabs instantly
            await this.broadcastUpdate({
                type: 'word-status-updated',
                key,
                word: knownWord,
            });

            // Try to sync immediately if enabled
            const enabled = await this.isEnabled();
            if (enabled) {
                await this.syncToServer();
            }
        }
    }

    /**
     * Mark multiple words with a status
     */
    async updateWordsStatus(words: string[], language: string, status: WordStatus): Promise<void> {
        const keys: string[] = [];
        const oldStatuses = new Map<string, number>();
        for (const requested of words) {
            const { key, word } = this._storedKeyFor(language, requested);
            keys.push(key);
            if (!oldStatuses.has(key)) oldStatuses.set(key, this._knownWordsCache.get(key)?.status ?? 0);
            const knownWord: KnownWord = {
                word: word.toLowerCase(),
                language,
                status,
                lastSeen: Date.now(),
                encounters: (this._knownWordsCache.get(key)?.encounters ?? 0) + 1,
                rev: this._nextRev(),
            };

            this._knownWordsCache.set(key, knownWord);
            this._pendingWords.set(key, knownWord);
            this._noteLocalChange(key, knownWord);
        }

        await this._persistCache(keys);

        // Batch changes count for the day like single ones (it used to count every word, even known ones).
        await this.broadcastUpdate();
        if (this._isWriter() && status > 0 && status < 99) {
            for (const [key, oldStatus] of oldStatuses) {
                if (oldStatus === 0 || oldStatus === 99) await this.recordMinedWord(key);
            }
        }

        const enabled = await this.isEnabled();
        if (enabled) {
            await this.syncToServer();
        }
    }

    // REMOVED: loadKnownWords() — was dead code calling /api/words which doesn't exist.
    // Words come from the Web App via the Mochila bridge, not from an API.
    // The local cache (_knownWordsCache) is populated from browser.storage on init
    // and updated via updateWordStatus() during user interaction.

    async syncToServer(): Promise<SyncResult> {
        if (this._syncInProgress || this._pendingWords.size === 0) {
            return { success: true, itemsSynced: 0 };
        }

        // MOCHILA PATTERN: We do NOT send data to server directly.
        // We just keep it in _pendingWords until the Web App asks for it.
        console.log(`[LN Backpack] Buffered ${this._pendingWords.size} words for next handshake.`);

        // We simulate a "success" so the UI doesn't think it failed,
        // but we DO NOT clear the pending words.
        return {
            success: true,
            itemsSynced: 0,
            errors: undefined,
        };
    }

    /**
     * MOCHILA: Get all pending data to hand off to Web App
     */
    getBackpackData(): KnownWord[] {
        return Array.from(this._pendingWords.values());
    }

    /**
     * MOCHILA: clear specific words after successful handoff
     */
    async clearBackpackData(wordKeys: string[], revs?: Record<string, number>): Promise<void> {
        await this.waitForCache(); // worker recien despertado por el CLEAR: sin esto se persistia el vocabulario vacio
        console.log(`[LN Backpack] Clearing ${wordKeys.length} items from backpack`);

        const touched: string[] = [];
        for (const key of wordKeys) {
            // Reconstruct key if needed, or assume we receive "language:word"
            // The Web App should send back the same keys or we match by word/lang
            // Ideally we accept "language:word" strings.
            const parts = splitWordKey(key);
            const normalized = parts ? buildWordKey(parts.language, parts.word) : key;
            // The web confirms the version of the word it absorbed: a word changed here since then stays.
            const absorbedRev = revs?.[key] ?? revs?.[normalized];
            const candidates = new Set([key, normalized]);
            touched.push(...candidates);
            for (const candidate of candidates) {
                const pending = this._pendingWords.get(candidate);
                if (pending && absorbedRev !== undefined && (pending.rev ?? 0) > absorbedRev) continue;
                this._pendingWords.delete(candidate);
            }
        }

        await this._persistCache(touched);
    }

    /**
    // REMOVED: pullFromServer() — was dead code calling /api/sync/pull which doesn't exist.
    // Data comes FROM the Web App via the Mochila bridge, not from a server API.

    /**
     * Force a full sync — with mochila pattern this just broadcasts
     * to the Web App that we have pending data.
     */
    async fullSync(): Promise<SyncResult> {
        const pushResult = await this.syncToServer();
        await this.broadcastUpdate();

        return {
            success: pushResult.success,
            itemsSynced: pushResult.itemsSynced,
            errors: pushResult.errors,
        };
    }

    /**
     * Get current sync status
     */
    getSyncStatus(): SyncStatus {
        return {
            lastSyncTimestamp: this._lastSyncTimestamp,
            pendingChanges: this._pendingWords.size,
            isOnline: true, // TODO: implement online detection
        };
    }

    /**
     * Get all known words for a language (from cache)
     */
    getKnownWordsForLanguage(language: string): KnownWord[] {
        const words: KnownWord[] = [];
        const normalizedLanguage = String(language || '').toLowerCase();

        for (const [, word] of this._knownWordsCache.entries()) {
            if (String(word.language || '').toLowerCase() === normalizedLanguage) {
                words.push(word);
            }
        }

        return words;
    }

    /**
     * Check if a word is known (status 5)
     */
    async isWordKnown(word: string, language: string): Promise<boolean> {
        const status = await this.getWordStatus(word, language);
        return isKnownWordStatus(status);
    }

    /**
     * Reload cache from persistent storage (useful for syncing between pages/extensions contexts)
     */
    async reloadLocalCache(force = false): Promise<void> {
        if (!force && this._followsStorage && this._replicaLoaded && this._cacheLoaded) {
            // Already current: every stored change since the last full read was applied as it happened.
            await this._initPromise;
            return;
        }
        // No clearCache() first: that left the replica empty (every word "unknown") until the read finished, and a
        // word change in that window was then persisted over the stored vocabulary.
        const loading = this._loadFromStorage();
        this._initPromise = loading;
        await loading;
    }

    private _nextRev(): number {
        this._lastRev = Math.max(Date.now(), this._lastRev + 1);
        return this._lastRev;
    }

    /** Version of the web's word replica held here, if any. */
    getWordsVersion(): number | undefined {
        return this._wordsVersion;
    }

    /** The web sent its whole vocabulary (once per session/account, or when this side asked for it). */
    async applyWordsSnapshot(version: number, words: WordEntry[]): Promise<{ version: number }> {
        await this.waitForCache();
        const result = applyWordsSnapshot(this._knownWordsCache, this._pendingWords, words);
        this._wordsVersion = version;
        this._lastSyncTimestamp = Date.now();
        await this._persistCache();
        console.log(`[LN Sync] Words snapshot v${version}: ${words.length} words, kept ${result.keptLocal} local`);
        return { version };
    }

    /**
     * The web sent only what changed. Applied only on top of the version held here; otherwise the web must send
     * a snapshot (nothing is guessed).
     */
    async applyWordsDelta(
        baseVersion: number,
        version: number,
        changes: WordEntry[]
    ): Promise<{ needSnapshot: true; version?: number } | { needSnapshot?: false; version: number }> {
        await this.waitForCache();
        if (this._wordsVersion === undefined || this._wordsVersion !== baseVersion) {
            return { needSnapshot: true, version: this._wordsVersion };
        }
        const { removed } = applyWordsDelta(this._knownWordsCache, this._pendingWords, changes);
        this._wordsVersion = version;
        this._lastSyncTimestamp = Date.now();
        await this._persistCache([...changes.map(wordEntryKey), ...removed]);
        return { version };
    }

    /**
     * The extension was connected to another Metheus account: nothing cached for the previous one may be shown
     * or handed to the new one. Drops the word cache, the words waiting in the backpack, the cached config
     * (decks, languages) and the stats, in memory and in storage. Mined cards live in the outbox, which keeps
     * them tagged with their account and never delivers them to a different one.
     */
    async resetAccountData(): Promise<void> {
        await this.waitForCache();
        this._knownWordsCache.clear();
        this._pendingWords.clear();
        this._wordsVersion = undefined;
        this._lastSyncTimestamp = 0;
        this._cachedDecks = [{ id: 'default', name: 'Default' }];
        this._cachedNoteTypes = [...DEFAULT_NOTE_TYPES];
        this._cachedNativeLanguage = 'es';
        this._cachedTargetLanguage = 'en';
        this._cachedMiningDeckId = '';
        this._cachedInterfaceLanguage = 'en';
        this._stats = { streak: 0, dailyGoalCurrent: 0, dailyGoalTotal: 20, totalKnownWords: 0, lastUpdated: 0 };
        this._temporarilyMutedTabIds.clear();
        // "Mined today" belonged to the previous account too: the new one starts the day at 0 until its web counts.
        this._dailyMinedWords = {};
        this._dailyWebBase = null;
        try {
            if (this._dailyMinedKey) await this._sessionArea().set({ [this._dailyMinedKey]: { words: {}, web: null } });
        } catch {
            // In memory it is already empty.
        }
        // The layout marker goes with the parts: the next write (even one issued while this removal runs) is a full one
        // and stores it again. A partial write left parts without it, read as the removed old single keys (empty) by
        // every new reader and by the background after a restart: the word and its backpack entry were lost.
        this._storedInParts = false;
        // @ts-ignore - browser is global in WebExtensions
        if (typeof browser !== 'undefined' && browser.storage) {
            await browser.storage.local.remove([
                ...VOCAB_STORAGE_KEYS,
                'ln_last_sync_ts',
                'ln_words_version',
                'ln_stats',
                'ln_cached_decks',
                'ln_cached_note_types',
                'ln_cached_native_language',
                'ln_cached_target_language',
                'ln_cached_mining_deck_id',
                'ln_cached_interface_language',
            ]);
        }
    }

    /**
     * Clear local cache (useful for logout or language change)
     */
    clearCache(): void {
        this._knownWordsCache.clear();
        this._pendingWords.clear();
        this._wordsVersion = undefined;
        this._cacheLoaded = false;
        this._replicaLoaded = false;
        this._lastSyncTimestamp = 0;
        this._initPromise = null;
    }

    /**
    // REMOVED: testConnection() — was dead code calling API routes that don't exist.
    // Connection status is determined by the bridge (EXTENSION_DETECTED message).

    /**
     * Update config received from Web App via bridge
     * (decks, noteTypes, etc.)
     */
    async updateConfig(config: MetheusBridgeConfig = {}): Promise<void> {
        await this.waitForCache(); // la carga inicial pisaria el cache de config y de vocabulario
        if (config.decks) {
            this._cachedDecks = config.decks;
        }
        if (config.noteTypes) {
            const incoming = config.noteTypes
                .map((n) => ({ id: String(n.id || '').toUpperCase(), name: n.name || n.id }))
                .filter((n) => SUPPORTED_NOTE_TYPES.has(n.id));

            const byId = new Map<string, { id: string; name: string }>();
            for (const nt of DEFAULT_NOTE_TYPES) {
                byId.set(nt.id, nt);
            }
            for (const nt of incoming) {
                byId.set(nt.id, nt);
            }

            this._cachedNoteTypes = Array.from(byId.values());
        }
        if (typeof config.nativeLanguage === 'string') {
            this._cachedNativeLanguage = config.nativeLanguage;
        }
        if (typeof config.targetLanguage === 'string') {
            this._cachedTargetLanguage = config.targetLanguage;
        }
        if (typeof config.miningDeckId === 'string') {
            this._cachedMiningDeckId = config.miningDeckId;
        }
        if (typeof config.interfaceLanguage === 'string') {
            this._cachedInterfaceLanguage = config.interfaceLanguage;
        }

        const incomingVocabulary = config.knownWords ?? config.vocabularyCache ?? config.vocabulary;
        if (incomingVocabulary) {
            const normalizedWords = this._normalizeBridgeKnownWords(incomingVocabulary);
            if (normalizedWords.length > 0) {
                // EXT-002 FIX: Preserve pending words that aren't in the incoming vocabulary.
                // Without this, words mined between the last handoff and config update are silently lost.
                const pendingToRestore = new Map(this._pendingWords);

                this._knownWordsCache.clear();
                for (const word of normalizedWords) {
                    const key = buildWordKey(word.language, word.word);
                    this._knownWordsCache.set(key, word);
                    // If the incoming vocabulary already contains this word, no need to keep it pending
                    pendingToRestore.delete(key);
                }
                this._pendingWords.clear();
                // Re-add any pending words NOT covered by the incoming vocabulary
                for (const [key, word] of pendingToRestore) {
                    this._pendingWords.set(key, word);
                }
                this._lastSyncTimestamp = Date.now();
                await this._persistCache();
                console.log(
                    `[LN Sync] Replaced vocabulary cache from bridge: ${normalizedWords.length} words, preserved ${pendingToRestore.size} pending`
                );
            }
        }

        // Persist to storage so they survive extension restart
        // @ts-ignore
        if (typeof browser !== 'undefined' && browser.storage) {
            await browser.storage.local.set({
                ln_cached_decks: this._cachedDecks,
                ln_cached_note_types: this._cachedNoteTypes,
                ln_cached_native_language: this._cachedNativeLanguage,
                ln_cached_target_language: this._cachedTargetLanguage,
                ln_cached_mining_deck_id: this._cachedMiningDeckId,
                ln_cached_interface_language: this._cachedInterfaceLanguage,
            });
        }
        console.log(
            `[LN Config] Updated: ${this._cachedDecks.length} decks, ${this._cachedNoteTypes.length} noteTypes, target=${this._cachedTargetLanguage}`
        );
    }

    private _normalizeBridgeKnownWords(value: KnownWord[] | Record<string, KnownWord>): KnownWord[] {
        const values = Array.isArray(value) ? value : Object.values(value || {});

        return values
            .map((entry) => {
                const word = String((entry as KnownWord)?.word || '')
                    .trim()
                    .toLowerCase();
                const language = String((entry as KnownWord)?.language || '')
                    .trim()
                    .toLowerCase();
                const rawStatus = Number((entry as KnownWord)?.status);
                const status = Math.max(
                    0,
                    Math.min(5, Number.isFinite(rawStatus) ? Math.floor(rawStatus) : 0)
                ) as WordStatus;

                if (!word || !language) {
                    return undefined;
                }

                return {
                    word,
                    language,
                    status,
                    lastSeen: Number.isFinite(Number((entry as KnownWord)?.lastSeen))
                        ? Number((entry as KnownWord).lastSeen)
                        : Date.now(),
                    encounters: Number.isFinite(Number((entry as KnownWord)?.encounters))
                        ? Number((entry as KnownWord).encounters)
                        : 1,
                } as KnownWord;
            })
            .filter((entry): entry is KnownWord => !!entry);
    }

    /**
     * Get decks from local cache (populated by Web App via bridge)
     */
    getDecks(): { id: string; name: string }[] {
        return this._cachedDecks;
    }

    /**
     * Get note types from local cache (populated by Web App via bridge)
     */
    getNoteTypes(): { id: string; name: string }[] {
        return this._cachedNoteTypes;
    }

    /**
     * Broadcast to all open Metheus Web App tabs that new data is available
     */
    setBroadcastTabFilter(filter: BroadcastTabFilter | undefined): void {
        this._broadcastTabFilter = filter;
    }

    async broadcastUpdate(data?: any): Promise<void> {
        // Safety check: specific APIs like tabs are only available in background/popup
        // @ts-ignore
        if (typeof browser !== 'undefined' && (!browser.tabs || !browser.tabs.query)) {
            console.warn('[LN Sync] Cannot broadcast from this context (no tabs API)');
            return;
        }

        try {
            const now = Date.now();
            for (const [tabId, expiresAt] of this._temporarilyMutedTabIds.entries()) {
                if (expiresAt <= now) {
                    this._temporarilyMutedTabIds.delete(tabId);
                }
            }

            // Find tabs that match the Web App URL (localhost or production)
            // We use the same matches as the bridge content script
            const tabs = await browser.tabs.query({
                url: metheusTabUrlPatterns(isLocalCardChannelAllowed()),
            });

            // A mined card carries its media: only the configured app receives it, not any localhost page.
            let cardChannel: ((url?: string) => boolean) | undefined;
            if (data?.type === 'card-created') {
                const configured = await this._settingsProvider.getSingle('metheusUrl');
                const allowLocal = isLocalCardChannelAllowed();
                cardChannel = (url) =>
                    isCardChannelOrigin(url, {
                        configuredUrl: typeof configured === 'string' ? configured : undefined,
                        allowLocal,
                    });
            }

            const candidateTabs: typeof tabs = [];
            // Account each tab answered the handshake with, when the filter reports it (stamped on the payload).
            const tabAccounts = new Map<number, string>();
            for (const tab of tabs) {
                // The mute exists to stop hammering tabs that have no bridge. When a handshake filter is set, a tab only
                // passes it with a live bridge (it answered HELLO since its last load), so a mute left by a send that
                // failed before that reload must not hide the tab: a card mined right after opening Metheus waited a
                // minute for nothing.
                const muted = !this._broadcastTabFilter && !!tab.id && this._temporarilyMutedTabIds.has(tab.id);
                if (!tab.id || muted || (cardChannel && !cardChannel(tab.url))) {
                    continue;
                }
                // Per-user web database: a page stores what it receives under ITS account, so a push goes only to
                // tabs that answered the handshake with the account the data belongs to.
                if (this._broadcastTabFilter) {
                    let decision: BroadcastTabDecision = false;
                    try {
                        decision = await this._broadcastTabFilter(tab, data);
                    } catch {
                        // Unknown routing: a push that cannot be routed is not sent (a card stays in the outbox).
                    }
                    if (!decision) {
                        continue;
                    }
                    this._temporarilyMutedTabIds.delete(tab.id);
                    if (typeof decision === 'object') {
                        tabAccounts.set(tab.id, decision.accountId);
                    }
                }
                candidateTabs.push(tab);
            }

            console.log(
                `[LN Sync] Broadcasting to ${candidateTabs.length}/${tabs.length} tabs. URLs:`,
                candidateTabs.map((t) => t.url)
            );

            for (const tab of candidateTabs) {
                if (tab.id) {
                    try {
                        console.log(`[LN Sync] Sending msg to tab ${tab.id} (${tab.url})`);
                        await browser.tabs.sendMessage(tab.id, {
                            type: 'METHEUS_BACKPACK_UPDATED',
                            // Payload for instant import; a live word/settings push names the account of this tab.
                            data: stampPushAccount(data, tabAccounts.get(tab.id)),
                        });
                    } catch (e) {
                        console.error(`[LN Sync] Failed to message tab ${tab.id}:`, e);
                        const reason = `${e}`.toLowerCase();
                        if (
                            reason.includes('receiving end does not exist') ||
                            reason.includes('could not establish connection')
                        ) {
                            this._temporarilyMutedTabIds.set(tab.id, Date.now() + 60_000);
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[LN Sync] Broadcast failed:', error);
        }
    }
}

// Singleton instance
let _instance: MetheusSyncService | null = null;
let _defaultBroadcastTabFilter: BroadcastTabFilter | undefined;

/**
 * Background: decides per tab whether a push may reach it, for the service that exists now or is created later. The
 * service is created on first use and reads the whole replica when created (~300 ms of the worker's thread with 50,000
 * words): setting its filter at startup created it on every wake, also for a dictionary lookup that never needs it.
 */
export function setMetheusBroadcastTabFilter(filter: BroadcastTabFilter | undefined): void {
    _defaultBroadcastTabFilter = filter;
    _instance?.setBroadcastTabFilter(filter);
}

export function getMetheusSyncService(settingsProvider: SettingsProvider): MetheusSyncService {
    if (!_instance) {
        _instance = new MetheusSyncService(settingsProvider);
        if (_defaultBroadcastTabFilter) _instance.setBroadcastTabFilter(_defaultBroadcastTabFilter);
    }
    return _instance;
}

/** Test hook: whether the service was created in this context. */
export const hasMetheusSyncServiceForTests = (): boolean => _instance !== null;

/** Test hook: forgets the service and its default filter. */
export const resetMetheusSyncServiceForTests = (): void => {
    _instance = null;
    _defaultBroadcastTabFilter = undefined;
};
