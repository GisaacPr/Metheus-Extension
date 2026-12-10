import Dexie, { Table } from 'dexie';

/**
 * Builds the word -> entries index without prototype keys, so words such as
 * "constructor" or "__proto__" are ordinary keys.
 */
export function buildIndexMap(entries: any[]): Record<string, any[]> {
    const indexMap: Record<string, any[]> = Object.create(null);
    if (!Array.isArray(entries)) return indexMap;
    for (const e of entries) {
        if (!e) continue;
        const rawW = e.w || e.word || e.d?.w || e.d?.word;
        if (!rawW) continue;
        const wKey = String(rawW).trim().toLowerCase();
        if (!wKey) continue;
        // Define as own property (also safe for "__proto__").
        if (!Object.prototype.hasOwnProperty.call(indexMap, wKey)) {
            Object.defineProperty(indexMap, wKey, { value: [], enumerable: true, writable: true, configurable: true });
        }
        indexMap[wKey].push(e);
    }
    return indexMap;
}

/** Own-property lookup in an index map (IndexedDB returns plain objects with a prototype). */
export function lookupIndexMap(indexMap: Record<string, any[]>, key: string): any[] | undefined {
    if (!Object.prototype.hasOwnProperty.call(indexMap, key)) return undefined;
    const hit = indexMap[key];
    return Array.isArray(hit) ? hit : undefined;
}

/** Normalized lookup key shared by import and lookup (must stay identical on both sides). */
function normalizeDictionaryKey(word: unknown): string {
    return String(word ?? '')
        .trim()
        .toLowerCase();
}

/** Key of a raw dictionary entry (`w` / `word`, optionally wrapped in `d`). */
function entryDictionaryKey(entry: any): string {
    if (!entry) return '';
    return normalizeDictionaryKey(entry.w || entry.word || entry.d?.w || entry.d?.word || '');
}

/**
 * A chunk is split into SHARD_COUNT small rows by a hash of the normalized word.
 * A lookup reads ONE shard (~1k entries, ~2 ms) instead of the whole chunk (up to
 * 66k entries / 10 MB, ~250 ms per lookup on the old bucket layout).
 */
export const SHARD_COUNT = 64;

export function shardIndexOf(key: string): number {
    let h = 5381;
    for (let i = 0; i < key.length; i++) {
        h = ((h << 5) + h + key.charCodeAt(i)) | 0;
    }
    return Math.abs(h) % SHARD_COUNT;
}

/** Splits entries into SHARD_COUNT arrays (some may be empty). Entries without a word are dropped. */
export function splitIntoShards(entries: any[]): any[][] {
    const shards: any[][] = Array.from({ length: SHARD_COUNT }, () => []);
    if (!Array.isArray(entries)) return shards;
    for (const entry of entries) {
        const key = entryDictionaryKey(entry);
        if (!key) continue;
        shards[shardIndexOf(key)].push(entry);
    }
    return shards;
}

const unwrapEntry = (entry: any) =>
    entry && entry.d && typeof entry.d === 'object' && !Array.isArray(entry.d) ? { ...entry, ...entry.d } : entry;

/** Chunk ids that are a single Latin letter are addressed by the word's first letter; the rest (OTHER, CJK, KO...) are always searched. */
export function selectChunksForWord<T extends { chunkId: string }>(chunks: T[], firstChar: string): T[] {
    const upper = firstChar.toUpperCase();
    const isStandardAlpha = upper.length === 1 && upper >= 'A' && upper <= 'Z';
    if (!isStandardAlpha) {
        // Accented Latin ("éclair" -> E): try the base letter plus the non-letter chunks first.
        const base = upper.normalize('NFD').charAt(0);
        if (base >= 'A' && base <= 'Z') {
            return chunks.filter((c) => !/^[A-Z]$/.test(String(c.chunkId)) || c.chunkId === base);
        }
        return chunks;
    }
    return chunks.filter((c) => !/^[A-Z]$/.test(String(c.chunkId)) || c.chunkId === upper);
}

// Interface for Dictionary Chunk Metadata
interface DictionaryChunk {
    id: string; // e.g. "en_A", "ja_1"
    language: string; // e.g. "en"
    sourceDictionaryId: string; // e.g. "LN_en", "English_dictionary"
    chunkId: string; // e.g. "A", "1"
    version: number; // e.g. 1
    loadedAt: number; // timestamp
    /** 2 = stored as shards (fast point lookups). Missing/1 = legacy whole-chunk bucket. */
    format?: number;
}

// One small slice of a chunk (see SHARD_COUNT).
interface StoredShard {
    id: string; // `${chunkRowId}_${shard}`
    language: string;
    shard: number;
    entries: any[];
}

// Interface for Dictionary Entry (Optimized for storage)
interface StoredDictionaryEntry {
    id: string; // e.g. "en_hello_123"
    w: string; // word (for indexing)
    lang: string; // language code
    d: any; // data (the full entry object)
}

// Interface for Dictionary Manifest/Status
interface DictionaryStatus {
    language: string;
    version: string;
    totalChunks: number;
    downloadedChunks: number;
    lastUpdated: number;
    isComplete: boolean;
    /** Revision of the published dictionary this install holds (manifest `rev`). Missing = previous generation. */
    rev?: number;
}

// Interface for Online Dictionary Cache
interface OnlineCacheEntry {
    id?: number;
    w: string;
    lang: string;
    entries: any[];
    fetchedAt: number;
}

export interface HoverLexemeCacheEntry {
    key: string;
    orderedCandidates: string[];
    bestMeaning: string;
    updatedAt: number;
}

export interface HoverContextCacheEntry {
    key: string;
    orderedCandidates: string[];
    bestCandidate: string;
    confidence: 'high' | 'medium' | 'low';
    updatedAt: number;
}

interface PhraseTranslationCacheEntry {
    key: string;
    algorithmVersion: number;
    sourceLanguage: string;
    targetLanguage: string;
    createdAt: number;
    sourceScope: 'public-shared' | 'private-local';
    normalizedTextHash: string;
    sourceFingerprint: string;
    translatedText: string;
    updatedAt: number;
}

interface DefinitionTranslationCacheEntry {
    key: string;
    algorithmVersion: number;
    sourceLanguage: string;
    targetLanguage: string;
    createdAt: number;
    sourceScope: 'public-shared' | 'private-local';
    definitionHash: string;
    translatedText: string;
    updatedAt: number;
}

interface AiDefinitionFallbackCacheEntry {
    key: string;
    algorithmVersion: number;
    sourceLanguage: string;
    targetLanguage: string;
    createdAt: number;
    updatedAt: number;
    sourceScope: 'public-shared' | 'private-local';
    lookupText: string;
    lookupHash: string;
    contextHash: string;
    sourceFingerprint: string;
    lemma: string | null;
    bestMeaning: string;
    shortDefinition: string;
    translations: string[];
    confidence: 'high' | 'medium' | 'low';
    mode: 'automatic' | 'on-demand';
    source: 'ai-fallback';
}

// Interface for Stored Bucket (Chunk-level entry storage for instant 2-second installs)
interface StoredBucket {
    id: string; // e.g. "en_LN_en_A"
    language: string;
    sourceDictionaryId: string;
    chunkId: string;
    version: number;
    entries: any[];
    indexMap?: Record<string, any[]>;
    loadedAt: number;
}

class DictionaryDatabase extends Dexie {
    chunks!: Table<DictionaryChunk, string>;
    buckets!: Table<StoredBucket, string>;
    shards!: Table<StoredShard, string>;
    entries!: Table<StoredDictionaryEntry, string>;
    status!: Table<DictionaryStatus, string>;
    onlineCache!: Table<OnlineCacheEntry, number>;
    hoverLexemeCache!: Table<HoverLexemeCacheEntry, string>;
    hoverContextCache!: Table<HoverContextCacheEntry, string>;
    phraseTranslationCache!: Table<PhraseTranslationCacheEntry, string>;
    definitionTranslationCache!: Table<DefinitionTranslationCacheEntry, string>;
    aiDefinitionFallbackCache!: Table<AiDefinitionFallbackCacheEntry, string>;

    constructor() {
        super('MetheusDictionaries');

        // Define schema
        this.version(1).stores({
            chunks: 'id, language, chunkId',
            entries: 'id, w, lang, [lang+w]', // Compound index for fast lookup
            status: 'language',
        });

        // Version 2: Add online dictionary cache store
        this.version(2).stores({
            chunks: 'id, language, chunkId',
            entries: 'id, w, lang, [lang+w]',
            status: 'language',
            onlineCache: '++id, [lang+w], fetchedAt',
        });

        // Version 3: Track sourceDictionaryId per chunk for reliable resume/skip per dictionary
        this.version(3).stores({
            chunks: 'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId]',
            entries: 'id, w, lang, [lang+w]',
            status: 'language',
            onlineCache: '++id, [lang+w], fetchedAt',
        });

        this.version(4).stores({
            chunks: 'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId]',
            entries: 'id, w, lang, [lang+w]',
            status: 'language',
            onlineCache: '++id, [lang+w], fetchedAt',
            hoverLexemeCache: 'key, updatedAt',
            hoverContextCache: 'key, updatedAt',
            phraseTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            definitionTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
        });

        this.version(5).stores({
            chunks: 'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId]',
            entries: 'id, w, lang, [lang+w]',
            status: 'language',
            onlineCache: '++id, [lang+w], fetchedAt',
            hoverLexemeCache: 'key, updatedAt',
            hoverContextCache: 'key, updatedAt',
            phraseTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            definitionTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            aiDefinitionFallbackCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
        });

        // Version 7: Re-index buckets store with compound index [language+chunkId] and language single key
        this.version(7).stores({
            chunks: 'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId]',
            buckets:
                'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId], [language+chunkId]',
            entries: 'id, w, lang, [lang+w]',
            status: 'language',
            onlineCache: '++id, [lang+w], fetchedAt',
            hoverLexemeCache: 'key, updatedAt',
            hoverContextCache: 'key, updatedAt',
            phraseTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            definitionTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            aiDefinitionFallbackCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
        });

        // Version 8: chunks are stored as small shards so a lookup reads ~1k entries instead of a 66k-entry bucket.
        this.version(8).stores({
            chunks: 'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId]',
            buckets:
                'id, language, sourceDictionaryId, chunkId, [language+sourceDictionaryId], [language+sourceDictionaryId+chunkId], [language+chunkId]',
            shards: 'id, language',
            entries: 'id, w, lang, [lang+w]',
            status: 'language',
            onlineCache: '++id, [lang+w], fetchedAt',
            hoverLexemeCache: 'key, updatedAt',
            hoverContextCache: 'key, updatedAt',
            phraseTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            definitionTranslationCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
            aiDefinitionFallbackCache: 'key, updatedAt, [sourceLanguage+targetLanguage]',
        });
    }

    // ── Chunk list cache (tiny rows; avoids a query per lookup) ───────────────
    private _chunkListCache = new Map<string, { at: number; chunks: DictionaryChunk[] }>();
    private static readonly CHUNK_LIST_TTL_MS = 3000;
    // Legacy (format 1) buckets read while they wait to be migrated. At most 2 stay in RAM.
    private _legacyBucketCache = new Map<string, Record<string, any[]>>();
    private _migrations = new Map<string, Promise<void>>();
    private static readonly SHARDS_PER_TX = 8;
    // Whether the pre-v2 per-entry table has rows for a language (checked once, it only ever shrinks).
    private _legacyEntriesCache = new Map<string, Promise<boolean>>();

    private _hasLegacyEntries(language: string): Promise<boolean> {
        let known = this._legacyEntriesCache.get(language);
        if (!known) {
            known = this.entries
                .where('lang')
                .equals(language)
                .first()
                .then((row) => !!row)
                .catch(() => false);
            this._legacyEntriesCache.set(language, known);
        }
        return known;
    }

    invalidateChunkList(language?: string): void {
        if (language) this._chunkListCache.delete(language);
        else this._chunkListCache.clear();
    }

    async getLanguageChunks(language: string): Promise<DictionaryChunk[]> {
        const cached = this._chunkListCache.get(language);
        if (cached && Date.now() - cached.at < DictionaryDatabase.CHUNK_LIST_TTL_MS) {
            return cached.chunks;
        }
        const chunks = await this.chunks.where('language').equals(language).toArray();
        this._chunkListCache.set(language, { at: Date.now(), chunks });
        return chunks;
    }

    /**
     * Store a chunk as shards. Replaces any legacy bucket of the same chunk.
     *
     * Contention rule: hover lookups queue behind any readwrite transaction that touches `shards`, so the import is
     * split into small transactions (SHARDS_PER_TX shards each, a few ms) with a yield in between, and the chunk row
     * is written LAST: until it exists the chunk is not searched, so lookups never see a half-imported chunk.
     * Rows are addressed by exact id (never by key prefix: chunk "JP" must not touch chunk "JP_hiragana").
     */
    async bucketImport(
        language: string,
        chunkId: string,
        version: number,
        entries: any[],
        sourceDictionaryId: string = 'default'
    ): Promise<void> {
        const bucketId = `${language}_${sourceDictionaryId}_${chunkId}`;
        const parts = splitIntoShards(entries);
        const rows: StoredShard[] = [];
        const emptyShardIds: string[] = [];
        parts.forEach((part, shard) => {
            if (part.length > 0) {
                rows.push({ id: `${bucketId}_${shard}`, language, shard, entries: part });
            } else {
                emptyShardIds.push(`${bucketId}_${shard}`);
            }
        });

        for (let i = 0; i < rows.length; i += DictionaryDatabase.SHARDS_PER_TX) {
            await this.shards.bulkPut(rows.slice(i, i + DictionaryDatabase.SHARDS_PER_TX));
            // Let queued hover reads run between write transactions.
            if (i + DictionaryDatabase.SHARDS_PER_TX < rows.length)
                await new Promise((resolve) => setTimeout(resolve, 0));
        }

        await this.transaction('rw', this.shards, this.buckets, this.chunks, async () => {
            // Re-importing a chunk must not leave stale shards behind (shards that are empty in the new data).
            await this.shards.bulkDelete(emptyShardIds);
            await this.buckets.delete(bucketId);
            await this.chunks.put({
                id: bucketId,
                language,
                sourceDictionaryId,
                chunkId,
                version,
                loadedAt: Date.now(),
                format: 2,
            });
        });
        this._legacyBucketCache.delete(bucketId);
        this.invalidateChunkList(language);
    }

    /** Chunks already imported. With `version`, only the ones imported at that dictionary revision count. */
    async getLoadedChunkIds(language: string, sourceDictionaryId: string, version?: number): Promise<Set<string>> {
        const chunks = await this.chunks
            .where('[language+sourceDictionaryId]')
            .equals([language, sourceDictionaryId])
            .toArray();
        return new Set(
            chunks.filter((chunk) => version === undefined || chunk.version === version).map((chunk) => chunk.chunkId)
        );
    }

    /**
     * Removes every dictionary of the language that is not in `keep` (the previous generation, once the new one is
     * fully installed). Rows are addressed by exact id, in small transactions so hover reads are not held up.
     */
    async removeOtherDictionaries(language: string, keep: string[]): Promise<number> {
        const all = await this.chunks.where('language').equals(language).toArray();
        const stale = all.filter((chunk) => !keep.includes(chunk.sourceDictionaryId));
        for (const chunk of stale) {
            const shardIds = Array.from({ length: SHARD_COUNT }, (_, shard) => `${chunk.id}_${shard}`);
            await this.transaction('rw', this.shards, this.buckets, this.chunks, async () => {
                // The chunk row goes first: without it the chunk is no longer searched.
                await this.chunks.delete(chunk.id);
                await this.shards.bulkDelete(shardIds);
                await this.buckets.delete(chunk.id);
            });
            this._legacyBucketCache.delete(chunk.id);
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        // Per-entry rows of very old installs (v1) are a previous generation too.
        if (await this._hasLegacyEntries(language)) {
            await this.entries.where('lang').equals(language).delete();
            this._legacyEntriesCache.delete(language);
        }
        if (stale.length > 0) this.invalidateChunkList(language);
        return stale.length;
    }

    private async _legacyBucketIndex(chunk: DictionaryChunk): Promise<Record<string, any[]> | undefined> {
        const cached = this._legacyBucketCache.get(chunk.id);
        if (cached) {
            // refresh recency
            this._legacyBucketCache.delete(chunk.id);
            this._legacyBucketCache.set(chunk.id, cached);
            return cached;
        }
        const bucket = await this.buckets.get(chunk.id);
        if (!bucket) return undefined;
        const index = bucket.indexMap ?? (Array.isArray(bucket.entries) ? buildIndexMap(bucket.entries) : undefined);
        if (!index) return undefined;
        this._legacyBucketCache.set(chunk.id, index);
        while (this._legacyBucketCache.size > 2) {
            const oldest = this._legacyBucketCache.keys().next().value;
            if (oldest === undefined) break;
            this._legacyBucketCache.delete(oldest);
        }
        return index;
    }

    /**
     * Fast lookup: reads ONE small shard per candidate chunk (~2 ms on a 100k-entry dictionary).
     * Legacy installs (whole-chunk buckets) are still answered, and are migrated to shards in the background.
     */
    async lookup(word: string, language: string): Promise<any[]> {
        if (!word) return [];
        const key = normalizeDictionaryKey(word);
        if (!key) return [];

        // Decomposed accents ("n" + U+0303, common in subtitles made on macOS) hash to another shard than the composed
        // form the dictionary is stored in. Try the composed form first; the stored key itself stays unchanged so
        // existing installs keep their shard layout.
        const composed = key.normalize('NFC');
        if (composed !== key) {
            const hits = await this._lookupKey(composed, language);
            if (hits.length > 0) return hits;
        }
        return this._lookupKey(key, language);
    }

    private async _lookupKey(key: string, language: string): Promise<any[]> {
        const chunks = await this.getLanguageChunks(language);
        const candidates = selectChunksForWord(chunks, key.charAt(0));
        let matches = await this._searchChunks(candidates, key, shardIndexOf(key));

        // The narrowed set is a heuristic for accented words: widen to every chunk before giving up.
        if (matches.length === 0 && candidates.length < chunks.length && !/^[a-z]$/.test(key.charAt(0))) {
            const rest = chunks.filter((c) => !candidates.includes(c));
            matches = await this._searchChunks(rest, key, shardIndexOf(key));
        }

        // Backward compatibility for very old installs (v1) that only have the per-entry table. Those installs
        // can also have rows in `chunks` (without buckets), so this must not depend on the chunk list being empty.
        if (matches.length === 0 && (await this._hasLegacyEntries(language))) {
            try {
                const legacyResults = await this.entries.where('[lang+w]').equals([language, key]).toArray();
                if (legacyResults.length > 0) {
                    return legacyResults.map((r) =>
                        r.d && typeof r.d === 'object' && !Array.isArray(r.d) ? { ...r, ...r.d } : r.d || r
                    );
                }
            } catch {
                // Ignore legacy table errors
            }
        }

        return matches;
    }

    private async _searchChunks(candidates: DictionaryChunk[], key: string, shardIdx: number): Promise<any[]> {
        const modern = candidates.filter((c) => c.format === 2);
        const legacy = candidates.filter((c) => c.format !== 2);
        const matches: any[] = [];

        if (modern.length > 0) {
            const rows = await this.shards.bulkGet(modern.map((c) => `${c.id}_${shardIdx}`));
            for (const row of rows) {
                if (!row || !Array.isArray(row.entries)) continue;
                for (const entry of row.entries) {
                    if (entryDictionaryKey(entry) === key) matches.push(unwrapEntry(entry));
                }
            }
        }

        for (const chunk of legacy) {
            const index = await this._legacyBucketIndex(chunk);
            if (index) {
                const hit = lookupIndexMap(index, key);
                if (hit) for (const entry of hit) matches.push(unwrapEntry(entry));
            } else {
                // The bucket was migrated between listing the chunks and reading it.
                const row = await this.shards.get(`${chunk.id}_${shardIdx}`);
                for (const entry of row?.entries ?? []) {
                    if (entryDictionaryKey(entry) === key) matches.push(unwrapEntry(entry));
                }
            }
        }

        return matches;
    }

    /**
     * Case variants (exact / lower / Title) all normalize to the same key, so one query is enough.
     * Kept for API compatibility.
     */
    async lookupWithFallback(word: string, language: string): Promise<any[]> {
        return this.lookup(word, language);
    }

    /**
     * Opens the language in the background: lists its chunks and (once, idle) migrates legacy buckets to shards.
     * Never required for lookups to work.
     */
    async warmLanguage(language: string): Promise<void> {
        await this.getLanguageChunks(language);
        void this.migrateLegacyBuckets(language).catch((error) => {
            console.warn(`[DictDB] Legacy bucket migration failed for '${language}'`, error);
        });
    }

    /** Converts format-1 buckets of a language to shards, one bucket at a time. */
    migrateLegacyBuckets(language: string): Promise<void> {
        const running = this._migrations.get(language);
        if (running) return running;

        const job = (async () => {
            const chunks = await this.chunks.where('language').equals(language).toArray();
            for (const chunk of chunks) {
                if (chunk.format === 2) continue;
                const bucket = await this.buckets.get(chunk.id);
                if (!bucket) continue;
                const entries =
                    Array.isArray(bucket.entries) && bucket.entries.length > 0
                        ? bucket.entries
                        : Object.values(bucket.indexMap ?? {}).flat();
                const rows: StoredShard[] = [];
                splitIntoShards(entries).forEach((part, shard) => {
                    if (part.length > 0) {
                        rows.push({ id: `${chunk.id}_${shard}`, language, shard, entries: part });
                    }
                });
                // The bucket was read outside the transactions (it is big), so every write step re-checks inside its
                // own transaction that the chunk still exists and is still legacy: a concurrent deleteLanguage or
                // re-import must win and is never resurrected by this stale copy. Shards go in small batches (hover
                // reads queue behind write transactions); the chunk flips to format 2 in the last, tiny transaction.
                const stillLegacy = async () => {
                    const fresh = await this.chunks.get(chunk.id);
                    if (!fresh || fresh.format === 2) return undefined;
                    const bucketKeys = await this.buckets.where('id').equals(chunk.id).primaryKeys();
                    return bucketKeys.length > 0 ? fresh : undefined;
                };
                let aborted = false;
                for (let i = 0; i < rows.length && !aborted; i += DictionaryDatabase.SHARDS_PER_TX) {
                    const batch = rows.slice(i, i + DictionaryDatabase.SHARDS_PER_TX);
                    await this.transaction('rw', this.shards, this.buckets, this.chunks, async () => {
                        if (!(await stillLegacy())) {
                            aborted = true;
                            return;
                        }
                        await this.shards.bulkPut(batch);
                    });
                    if (!aborted) await new Promise((resolve) => setTimeout(resolve, 0));
                }
                if (!aborted) {
                    await this.transaction('rw', this.shards, this.buckets, this.chunks, async () => {
                        const fresh = await stillLegacy();
                        if (!fresh) return;
                        await this.buckets.delete(chunk.id);
                        await this.chunks.put({ ...fresh, format: 2 });
                    });
                }
                this._legacyBucketCache.delete(chunk.id);
                this.invalidateChunkList(language);
                // Yield so hover lookups interleave with the migration.
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        })().finally(() => {
            this._migrations.delete(language);
        });
        this._migrations.set(language, job);
        return job;
    }

    /**
     * Check if a language is fully downloaded
     */
    async isLanguageDownloaded(language: string): Promise<boolean> {
        const status = await this.status.get(language);
        return !!status?.isComplete;
    }

    async getLanguageStatus(language: string): Promise<DictionaryStatus | undefined> {
        return this.status.get(language);
    }

    /**
     * Delete all data associated with a language
     */
    async deleteLanguage(language: string): Promise<void> {
        await this.transaction('rw', [this.chunks, this.buckets, this.shards, this.entries, this.status], async () => {
            // 1. Delete Status
            await this.status.delete(language);

            // 2. Delete Chunks
            await this.chunks.where('language').equals(language).delete();

            // 3. Delete Buckets (legacy) and shards
            await this.buckets.where('language').equals(language).delete();
            await this.shards.where('language').equals(language).delete();

            // 4. Delete Entries (Legacy)
            await this.entries.where('lang').equals(language).delete();
        });
        this.invalidateChunkList(language);
        this._legacyEntriesCache.delete(language);
        for (const id of [...this._legacyBucketCache.keys()]) {
            if (id.startsWith(language + '_')) this._legacyBucketCache.delete(id);
        }
    }

    // ── Online Cache Methods ──────────────────────────────────────────────

    /**
     * Get cached online lookup result for a word+language pair.
     */
    async getOnlineCache(word: string, language: string): Promise<OnlineCacheEntry | undefined> {
        try {
            const results = await this.onlineCache.where('[lang+w]').equals([language, word.toLowerCase()]).toArray();
            return results.length > 0 ? results[0] : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Store online lookup result in cache.
     */
    async setOnlineCache(word: string, language: string, entries: any[]): Promise<void> {
        const normalizedWord = word.toLowerCase();
        try {
            // Borrado + alta en una sola transaccion: dos escrituras simultaneas de la misma palabra
            // se serializan y no dejan filas duplicadas.
            await this.transaction('rw', this.onlineCache, async () => {
                await this.onlineCache.where('[lang+w]').equals([language, normalizedWord]).delete();
                await this.onlineCache.add({
                    w: normalizedWord,
                    lang: language,
                    entries,
                    fetchedAt: Date.now(),
                });
            });
        } catch (e) {
            console.warn('[DictDB] Failed to write online cache:', e);
        }
    }

    /**
     * Delete expired online cache entries.
     */
    async cleanExpiredOnlineCache(ttlMs: number): Promise<number> {
        const cutoff = Date.now() - ttlMs;
        try {
            const count = await this.onlineCache.where('fetchedAt').below(cutoff).delete();
            return count;
        } catch {
            return 0;
        }
    }

    async getAiDefinitionFallbackCache(key: string): Promise<AiDefinitionFallbackCacheEntry | undefined> {
        try {
            return await this.aiDefinitionFallbackCache.get(key);
        } catch {
            return undefined;
        }
    }

    async setAiDefinitionFallbackCache(entry: AiDefinitionFallbackCacheEntry): Promise<void> {
        try {
            await this.aiDefinitionFallbackCache.put(entry);
        } catch (e) {
            console.warn('[DictDB] Failed to write AI definition fallback cache:', e);
        }
    }
}

export const db = new DictionaryDatabase();
