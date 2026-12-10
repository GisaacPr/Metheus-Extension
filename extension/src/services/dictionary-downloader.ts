import { db } from './db/dictionary-db';
import { SettingsProvider } from '@metheus/common/settings';

/**
 * Service to handle downloading dictionaries
 * Simulates the "API gives me a link" flow by constructing CDN URLs or asking API.
 */
type DictionaryManifestEntry = {
    dictionary: string;
    language?: string;
    /** Bumped on every publication: an install with another revision downloads the dictionary again. */
    rev?: number;
    chunks?: Record<string, unknown>;
};

type DictionaryPlan = {
    dictId: string;
    chunks: string[];
};

export class DictionaryDownloadService {
    private static CHUNK_CONCURRENCY = 8; // Ultra-fast parallel chunk downloads (8 concurrent streams)
    // v2 packages: `<lang>` (expert head + current entries + frequent forms) and `<lang>_wikt` (Wiktionary tail).
    // The previous generation stays published one level up for extension versions that still read it.
    private static CDN_BASE_URL = 'https://cdn.metheus.app/file/metheus-assets/dictionaries/v2';

    /**
     * Get the base URL for the dictionary manifest/chunks.
     */
    static getSourceConfig(): { baseUrl: string; manifestUrl: string } {
        const baseUrl = this.CDN_BASE_URL;
        return {
            baseUrl: baseUrl,
            manifestUrl: `${baseUrl}/_STATS_PHASE2.json`,
        };
    }

    private static async fetchManifest(): Promise<DictionaryManifestEntry[]> {
        const res = await fetch(this.getSourceConfig().manifestUrl);
        if (!res.ok) throw new Error(`Dictionary manifest unavailable (${res.status})`);
        const manifest = await res.json();
        if (!Array.isArray(manifest)) throw new Error('Dictionary manifest unavailable');
        return manifest;
    }

    /** Published revision of each language's main dictionary. Throws when the manifest cannot be read. */
    static async publishedRevisions(): Promise<Record<string, number>> {
        const revisions: Record<string, number> = {};
        for (const entry of await this.fetchManifest()) {
            if (entry.language && entry.dictionary === entry.language) revisions[entry.language] = entry.rev ?? 1;
        }
        return revisions;
    }

    /**
     * Download and install a dictionary for a specific language
     */
    static async downloadDictionary(
        settingsProvider: SettingsProvider,
        language: string,
        onProgress?: (percent: number, status: string) => void,
        explicitDictionaryIds?: string[]
    ): Promise<void> {
        void settingsProvider;
        const source = this.getSourceConfig();

        // 1. Fetch Manifest
        onProgress?.(0, 'Checking manifest...');
        // Without the manifest neither the chunk list nor the revision is known: fail (the queue retries later)
        // instead of importing a guessed chunk list and retiring the dictionaries that are installed.
        const manifest = await this.fetchManifest();
        const targetDicts = this.resolveTargetDictionaries(language, manifest, explicitDictionaryIds);
        const mainEntry = manifest.find((entry) => entry.dictionary === targetDicts[0]);
        if (!mainEntry?.chunks) throw new Error(`No published dictionary for '${language}'`);
        const rev = mainEntry.rev ?? 1;

        console.log(`[DictDownloader] Downloading dictionaries for ${language}:`, targetDicts);

        const plans: DictionaryPlan[] = targetDicts.map((dictId) => ({
            dictId,
            chunks: this.resolveChunkIds(dictId, manifest),
        }));
        const totalChunks = plans.reduce((sum, plan) => sum + plan.chunks.length, 0);

        // Preserve already-downloaded chunk count on resume (don't reset to 0)
        const existingStatus = await db.status.get(language);
        const initialDownloaded = existingStatus?.rev === rev ? (existingStatus.downloadedChunks ?? 0) : 0;

        await db.status.put({
            language,
            version: '3',
            rev,
            totalChunks,
            downloadedChunks: Math.min(initialDownloaded, totalChunks),
            lastUpdated: Date.now(),
            isComplete: false,
        });

        let completedAcrossAll = 0;
        let failedAcrossAll = 0;

        // Process dictionary IDs serially to avoid DB and decompression contention.
        for (const plan of plans) {
            const completedBefore = completedAcrossAll;
            const result = await this.downloadSingleDictionary(
                source.baseUrl,
                language,
                plan,
                rev,
                (completedForDict, totalForDict, status) => {
                    const completedTotal = completedBefore + completedForDict;
                    const progress =
                        totalChunks > 0
                            ? Math.max(0, Math.min(100, Math.round((completedTotal / totalChunks) * 100)))
                            : 100;

                    onProgress?.(progress, `${plan.dictId}: ${status}`);
                    void db.status.put({
                        language,
                        version: '3',
                        rev,
                        totalChunks,
                        downloadedChunks: Math.min(totalChunks, completedTotal),
                        lastUpdated: Date.now(),
                        isComplete: false,
                    });

                    // Prevent TypeScript "unused arg" if we change this callback shape in the future.
                    void totalForDict;
                }
            );

            completedAcrossAll += result.completed;
            failedAcrossAll += result.failed;
        }

        if (failedAcrossAll > 0) {
            console.warn(
                `[DictDownloader] ${language} completed with ${failedAcrossAll} missing parts (handled gracefully).`
            );
        }

        const isComplete = failedAcrossAll === 0;
        await db.status.put({
            language,
            version: '3',
            rev,
            totalChunks,
            downloadedChunks: isComplete ? totalChunks : Math.min(totalChunks, completedAcrossAll),
            lastUpdated: Date.now(),
            isComplete,
        });

        if (!isComplete) {
            onProgress?.(
                totalChunks > 0 ? Math.round((completedAcrossAll / totalChunks) * 100) : 0,
                `Incomplete: ${failedAcrossAll} parts missing, retry to download them`
            );
            return;
        }

        // The new generation is complete: the previous one (other dictionary ids) is no longer needed.
        try {
            await db.removeOtherDictionaries(language, targetDicts);
        } catch (e) {
            console.warn(`[DictDownloader] Could not remove previous dictionaries of ${language}`, e);
        }

        onProgress?.(100, 'Complete');
    }

    private static resolveTargetDictionaries(
        language: string,
        manifest: DictionaryManifestEntry[],
        explicitDictionaryIds?: string[]
    ): string[] {
        // Priority 1: Use explicit IDs from config (Standard Parity)
        if (explicitDictionaryIds && explicitDictionaryIds.length > 0) {
            return explicitDictionaryIds;
        }

        // Priority 2: every dictionary the manifest lists for the language, the main one (`<lang>`) first
        const manifestDicts = manifest
            .filter((entry) => entry.language === language)
            .map((entry) => entry.dictionary)
            .sort((a, b) => Number(b === language) - Number(a === language));
        return manifestDicts.length > 0 ? manifestDicts : [language];
    }

    private static resolveChunkIds(dictId: string, manifest: DictionaryManifestEntry[]): string[] {
        // A dictionary the manifest does not list has nothing to download (chunk ids are not guessable).
        const dictStats = manifest.find((entry) => entry.dictionary === dictId);
        return dictStats?.chunks ? Object.keys(dictStats.chunks).sort() : [];
    }

    private static async downloadSingleDictionary(
        baseUrl: string,
        language: string,
        plan: DictionaryPlan,
        rev: number,
        onProgress: (completed: number, total: number, status: string) => void
    ): Promise<{ completed: number; failed: number }> {
        const total = plan.chunks.length;
        // Chunks imported at another revision are downloaded again (bucketImport replaces them in place).
        const loadedChunks = await db.getLoadedChunkIds(language, plan.dictId, rev);
        const pendingChunks: string[] = [];

        let completed = 0; // Includes already imported chunks for resume support
        let failed = 0;

        for (const chunkId of plan.chunks) {
            if (loadedChunks.has(chunkId)) {
                completed++;
            } else {
                pendingChunks.push(chunkId);
            }
        }

        onProgress(completed, total, `Downloaded ${completed}/${total} parts`);

        // Process in batches: parallel HTTP fetch, sequential DB import with micro-yields
        for (let i = 0; i < pendingChunks.length; i += this.CHUNK_CONCURRENCY) {
            const batch = pendingChunks.slice(i, i + this.CHUNK_CONCURRENCY);

            const fetchedBatch = await Promise.allSettled(
                batch.map(async (chunkId) => {
                    const data = await this.fetchChunkData(baseUrl, plan.dictId, chunkId, rev);
                    return { chunkId, data };
                })
            );

            // Sequential IndexedDB import to prevent transaction lock contention
            for (const res of fetchedBatch) {
                if (res.status === 'fulfilled') {
                    const { chunkId, data } = res.value;
                    try {
                        await db.bucketImport(language, chunkId, rev, data, plan.dictId);
                        completed++;
                    } catch (e) {
                        console.error(`[DictDownloader] Failed DB import chunk ${chunkId} for ${plan.dictId}`, e);
                        failed++;
                    }
                } else {
                    console.error(`[DictDownloader] Failed network download for ${plan.dictId}`, res.reason);
                    failed++;
                }

                // Micro-yield to keep JS main thread free for IPC events & hover popups
                await new Promise((r) => setTimeout(r, 0));
            }

            onProgress(completed, total, `Downloaded ${completed}/${total} parts`);
        }

        if (failed > 0) {
            console.warn(`[DictDownloader] ${plan.dictId} completed with ${failed} errors`);
        }

        return { completed, failed };
    }

    /**
     * Fetch chunk data over HTTP (GZIP priority with JSON fallback)
     */
    /**
     * Fetch chunk data over HTTP (GZIP priority with JSON fallback & robust 404 safety)
     */
    private static async fetchChunkData(baseUrl: string, dictId: string, chunkId: string, rev?: number): Promise<any> {
        // The revision goes in the URL: the CDN keeps each file for 4 hours per URL, and without it a new revision
        // could receive the old file and be stored as if it were the new one.
        const query = rev ? `?rev=${rev}` : '';
        const gzUrl = `${baseUrl}/${dictId}/${chunkId}.json.gz${query}`;
        const jsonUrl = `${baseUrl}/${dictId}/${chunkId}.json${query}`;

        // Becomes true when a failure is not a definitive "chunk does not exist" (404).
        let transientFailure = false;

        // 1. Try GZIP first with retries
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                const res = await fetch(gzUrl);
                if (res.ok) {
                    if (typeof DecompressionStream !== 'undefined') {
                        const ds = new DecompressionStream('gzip');
                        const decompressed = res.body?.pipeThrough(ds);
                        if (decompressed) {
                            const data = await new Response(decompressed).json();
                            if (Array.isArray(data)) return data;
                        }
                    }
                    transientFailure = true;
                } else if (res.status === 404) {
                    break; // Move to JSON fallback immediately
                } else {
                    transientFailure = true;
                }
            } catch (e: any) {
                transientFailure = true;
                if (attempt < 3) {
                    await new Promise((r) => setTimeout(r, 300 * attempt));
                }
            }
        }

        // 2. Try JSON fallback
        try {
            const res = await fetch(jsonUrl);
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) return data;
                transientFailure = true;
            } else if (res.status !== 404) {
                transientFailure = true;
            }
        } catch (e) {
            transientFailure = true;
            console.warn(`[DictDownloader] JSON fetch failed for chunk ${chunkId} in ${dictId}`, e);
        }

        // Network/server errors must not be stored as an empty (loaded) bucket.
        if (transientFailure) {
            throw new Error(`Chunk ${chunkId} for ${dictId} could not be downloaded`);
        }

        // 3. Graceful fallback: If a chunk is missing on CDN (404), return [] instead of crashing the entire download process
        console.warn(
            `[DictDownloader] Chunk ${chunkId} for ${dictId} is empty or unavailable, using empty bucket fallback.`
        );
        return [];
    }
}
