import type { KnownWord } from './metheus-sync';

/**
 * How the word replica and the backpack are laid out in storage.local.
 *
 * They used to be two keys holding everything (`ln_vocabulary_cache`, `ln_pending_changes`). storage.local rewrites a
 * key whole, so with 50,000 words every marked word wrote ~6 MB, and storage.onChanged delivered the old and the new
 * value (~12 MB) to every tab and frame with a listener. Now each map is split into `VOCAB_SHARDS` parts by a hash of
 * the word key: a change rewrites only the parts of the keys it touched.
 *
 * `VOCAB_LAYOUT_KEY` says the parts are there. Without it the old two keys are read; the first full write migrates them.
 * Changing `VOCAB_SHARDS` needs new part key names (the parts are read by name).
 */
export const LEGACY_VOCABULARY_KEY = 'ln_vocabulary_cache';
export const LEGACY_PENDING_KEY = 'ln_pending_changes';
export const VOCAB_LAYOUT_KEY = 'ln_vocab_layout';
export const VOCAB_SHARDS = 64;

const WORDS_PART_PREFIX = 'ln_vocab_part_';
const PENDING_PART_PREFIX = 'ln_pending_part_';

const wordsPartKey = (index: number) => `${WORDS_PART_PREFIX}${index}`;
const pendingPartKey = (index: number) => `${PENDING_PART_PREFIX}${index}`;

/** Part (0..VOCAB_SHARDS-1) of a word key: FNV-1a, stable across versions and contexts. */
export const vocabShardOf = (key: string): number => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) % VOCAB_SHARDS;
};

const ALL_SHARDS = Array.from({ length: VOCAB_SHARDS }, (_, i) => i);

/** Every storage key that holds the replica or the backpack, in either layout. */
export const VOCAB_STORAGE_KEYS: string[] = [
    LEGACY_VOCABULARY_KEY,
    LEGACY_PENDING_KEY,
    VOCAB_LAYOUT_KEY,
    ...ALL_SHARDS.map(wordsPartKey),
    ...ALL_SHARDS.map(pendingPartKey),
];

/** True for a storage key whose change means the vocabulary changed. */
export const isVocabularyStorageKey = (key: string): boolean =>
    key === LEGACY_VOCABULARY_KEY || key.startsWith(WORDS_PART_PREFIX);

const fill = (target: Map<string, KnownWord>, stored: unknown) => {
    if (!stored || typeof stored !== 'object') return;
    for (const [key, word] of Object.entries(stored as Record<string, KnownWord>)) {
        target.set(key, word);
    }
};

/** Reads the replica and the backpack out of a storage.local.get result for `VOCAB_STORAGE_KEYS`. */
export const readStoredVocabulary = (
    stored: Record<string, unknown>
): { words: Map<string, KnownWord>; pending: Map<string, KnownWord>; sharded: boolean } => {
    const words = new Map<string, KnownWord>();
    const pending = new Map<string, KnownWord>();
    const sharded = stored[VOCAB_LAYOUT_KEY] === VOCAB_SHARDS;
    if (sharded) {
        for (const index of ALL_SHARDS) {
            fill(words, stored[wordsPartKey(index)]);
            fill(pending, stored[pendingPartKey(index)]);
        }
    } else {
        fill(words, stored[LEGACY_VOCABULARY_KEY]);
        fill(pending, stored[LEGACY_PENDING_KEY]);
    }
    return { words, pending, sharded };
};

const countWordsIn = (source: unknown, wanted: string, accept: (status: number) => boolean): number => {
    if (!source || typeof source !== 'object') return 0;
    let count = 0;
    for (const word of Object.values(source as Record<string, KnownWord>)) {
        if (String(word?.language || '').toLowerCase() === wanted && accept(word.status)) count++;
    }
    return count;
};

/** Counts the stored words of `language` (any letter case) whose status passes `accept`, without building the maps. */
export const countStoredWords = (
    stored: Record<string, unknown>,
    language: string,
    accept: (status: number) => boolean
): number => {
    const wanted = String(language || '').toLowerCase();
    const sources =
        stored[VOCAB_LAYOUT_KEY] === VOCAB_SHARDS
            ? ALL_SHARDS.map((index) => stored[wordsPartKey(index)])
            : [stored[LEGACY_VOCABULARY_KEY]];
    return sources.reduce<number>((count, source) => count + countWordsIn(source, wanted, accept), 0);
};

/**
 * How a storage.onChanged event changes `countStoredWords` (from the old and new value of each part it carries), or
 * undefined when it cannot be told part by part (the caller counts again).
 */
export const storedWordsCountChange = (
    changes: Record<string, StorageChange>,
    language: string,
    accept: (status: number) => boolean
): number | undefined => {
    const parts = vocabularyPartChanges(changes);
    if (!parts) return undefined;
    const wanted = String(language || '').toLowerCase();
    return parts.words.reduce<number>(
        (delta, change) =>
            delta + countWordsIn(change.newValue, wanted, accept) - countWordsIn(change.oldValue, wanted, accept),
        0
    );
};

/** What the extension pages show of the stored vocabulary. */
export interface StoredVocabularyCounts {
    /** Stored words whose status passed `accept`, per language (lower case). */
    byLanguage: Record<string, number>;
    /** Words waiting in the backpack. */
    pending: number;
}

const addWordsByLanguage = (
    target: Record<string, number>,
    source: unknown,
    sign: 1 | -1,
    accept: (status: number) => boolean
) => {
    if (!source || typeof source !== 'object') return;
    for (const word of Object.values(source as Record<string, KnownWord>)) {
        if (!word || !accept(word.status)) continue;
        const language = String(word?.language || '').toLowerCase();
        target[language] = (target[language] ?? 0) + sign;
    }
};

const sizeOf = (source: unknown): number =>
    source && typeof source === 'object' ? Object.keys(source as object).length : 0;

/** `StoredVocabularyCounts` of a storage.local.get result for `VOCAB_STORAGE_KEYS`, in one pass over the words. */
export const countStoredVocabulary = (
    stored: Record<string, unknown>,
    accept: (status: number) => boolean
): StoredVocabularyCounts => {
    const sharded = stored[VOCAB_LAYOUT_KEY] === VOCAB_SHARDS;
    const words = sharded ? ALL_SHARDS.map((index) => stored[wordsPartKey(index)]) : [stored[LEGACY_VOCABULARY_KEY]];
    const pending = sharded ? ALL_SHARDS.map((index) => stored[pendingPartKey(index)]) : [stored[LEGACY_PENDING_KEY]];
    const byLanguage: Record<string, number> = {};
    for (const part of words) addWordsByLanguage(byLanguage, part, 1, accept);
    return { byLanguage, pending: pending.reduce<number>((count, part) => count + sizeOf(part), 0) };
};

/**
 * `counts` after a storage.onChanged event of storage.local (from the old and new value of each part it carries), or
 * undefined when it cannot be told part by part (the caller counts again). The same object when nothing changed.
 */
export const applyStoredVocabularyCountsChange = (
    counts: StoredVocabularyCounts,
    changes: Record<string, StorageChange>,
    accept: (status: number) => boolean
): StoredVocabularyCounts | undefined => {
    const parts = vocabularyPartChanges(changes);
    if (!parts) return undefined;
    if (parts.words.length === 0 && parts.pending.length === 0) return counts;
    const byLanguage = { ...counts.byLanguage };
    for (const change of parts.words) {
        addWordsByLanguage(byLanguage, change.oldValue, -1, accept);
        addWordsByLanguage(byLanguage, change.newValue, 1, accept);
    }
    const pending = parts.pending.reduce<number>(
        (count, change) => count + sizeOf(change.newValue) - sizeOf(change.oldValue),
        counts.pending
    );
    return { byLanguage, pending };
};

/**
 * The storage items to write for the parts that hold `changedKeys` (every part, plus the layout marker, when
 * undefined). A part is written whole, with every word of it: an empty object when none is left.
 */
export const vocabularyStorageItems = (
    words: Map<string, KnownWord>,
    pending: Map<string, KnownWord>,
    changedKeys?: Iterable<string>
): Record<string, unknown> => {
    const shards = changedKeys === undefined ? undefined : new Set([...changedKeys].map(vocabShardOf));
    const wordParts: Record<string, KnownWord>[] = [];
    const pendingParts: Record<string, KnownWord>[] = [];
    for (const index of shards ?? ALL_SHARDS) {
        wordParts[index] = {};
        pendingParts[index] = {};
    }
    const put = (map: Map<string, KnownWord>, parts: Record<string, KnownWord>[]) => {
        for (const [key, word] of map) {
            const part = parts[vocabShardOf(key)];
            if (part) part[key] = word;
        }
    };
    put(words, wordParts);
    put(pending, pendingParts);
    const items: Record<string, unknown> = {};
    for (const index of shards ?? ALL_SHARDS) {
        items[wordsPartKey(index)] = wordParts[index];
        items[pendingPartKey(index)] = pendingParts[index];
    }
    if (!shards) items[VOCAB_LAYOUT_KEY] = VOCAB_SHARDS;
    return items;
};

type StorageChange = { oldValue?: unknown; newValue?: unknown };

/**
 * The part updates in a storage.onChanged event of storage.local, or undefined when the event cannot be applied part
 * by part (the layout marker changed, or the old single keys were written): the reader then re-reads everything.
 */
export const vocabularyPartChanges = (
    changes: Record<string, StorageChange>
): { words: StorageChange[]; pending: StorageChange[] } | undefined => {
    if (VOCAB_LAYOUT_KEY in changes) return undefined;
    if (changes[LEGACY_VOCABULARY_KEY]?.newValue !== undefined || changes[LEGACY_PENDING_KEY]?.newValue !== undefined) {
        return undefined;
    }
    const words: StorageChange[] = [];
    const pending: StorageChange[] = [];
    for (const [key, change] of Object.entries(changes)) {
        if (key.startsWith(WORDS_PART_PREFIX)) words.push(change);
        else if (key.startsWith(PENDING_PART_PREFIX)) pending.push(change);
    }
    return { words, pending };
};

/** Brings `target` from a part's old content to its new one (a removed part empties what it held). */
export const applyVocabularyPartChange = (target: Map<string, KnownWord>, change: StorageChange): void => {
    const next =
        change.newValue && typeof change.newValue === 'object' ? (change.newValue as Record<string, KnownWord>) : {};
    if (change.oldValue && typeof change.oldValue === 'object') {
        for (const key of Object.keys(change.oldValue)) {
            if (!(key in next)) target.delete(key);
        }
    }
    for (const [key, word] of Object.entries(next)) {
        target.set(key, word);
    }
};

type StorageChangeListener = (changes: Record<string, StorageChange>, areaName: string) => void;

/**
 * Keeps `StoredVocabularyCounts` of storage.local current for an extension page: counts once, then adjusts the counts
 * from the storage events (each carries the old and new value of the parts it changed), and counts again only when an
 * event cannot be applied part by part. The popup, the side panel and the settings page used to load the whole replica
 * into a MetheusSyncService and read it again after every marked word (~6 MB with 50,000 words), then walk it once per
 * supported language. Returns a function that stops following.
 */
export const followStoredVocabularyCounts = (
    storage: {
        local: { get: (keys: string[]) => Promise<Record<string, any>> };
        onChanged: {
            addListener: (listener: StorageChangeListener) => void;
            removeListener: (listener: StorageChangeListener) => void;
        };
    },
    accept: (status: number) => boolean,
    onCounts: (counts: StoredVocabularyCounts) => void
): (() => void) => {
    let counts: StoredVocabularyCounts | undefined;
    let reading = false;
    let changedWhileReading = false;
    let stopped = false;

    const count = async () => {
        if (reading) {
            changedWhileReading = true;
            return;
        }
        reading = true;
        changedWhileReading = false;
        try {
            counts = countStoredVocabulary(await storage.local.get(VOCAB_STORAGE_KEYS), accept);
        } catch (e) {
            console.warn('[Metheus] Could not count the stored vocabulary', e);
        } finally {
            reading = false;
        }
        if (stopped) return;
        if (counts) onCounts(counts);
        // A change stored while the read was in flight may be missing from what it returned: count again.
        if (changedWhileReading) void count();
    };

    const listener: StorageChangeListener = (changes, areaName) => {
        if (areaName !== 'local' || stopped) return;
        if (!Object.keys(changes).some((key) => VOCAB_STORAGE_KEYS.includes(key))) return;
        if (reading) {
            changedWhileReading = true;
            return;
        }
        const next = counts && applyStoredVocabularyCountsChange(counts, changes, accept);
        if (!next) {
            void count();
            return;
        }
        if (next === counts) return;
        counts = next;
        onCounts(counts);
    };

    storage.onChanged.addListener(listener);
    void count();
    return () => {
        stopped = true;
        storage.onChanged.removeListener(listener);
    };
};
