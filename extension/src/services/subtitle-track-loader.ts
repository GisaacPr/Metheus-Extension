/**
 * Loads the tracks a user (or the auto-sync) picked, tolerating partial failure.
 *
 * Before, one failing secondary track (say the translation) aborted the whole sync and the track that downloaded fine
 * was thrown away too. Now every track that arrived is applied and the error is shown only for the ones that failed.
 * Nothing is applied for a video that is no longer the current one (the user navigated while the download ran).
 */

export interface TrackRequest {
    /** File name shown to the player. */
    name: string;
    /** Short text for error messages. */
    label: string;
    language?: string;
    extension: string;
    url?: string | string[];
    localFile?: boolean;
}

export interface SerializedFile {
    name: string;
    base64: string;
}

/**
 * - `synced`: everything the user asked for is loaded.
 * - `failed`: nothing usable was loaded, or (interactive only) some tracks failed and the error is on screen.
 * - `stale`: the video changed while downloading; nothing was applied and nothing was reported.
 */
export type LoadResult = 'synced' | 'failed' | 'stale';

export interface TrackLoaderDeps {
    subtitlesForUrl: (request: TrackRequest) => Promise<SerializedFile[] | undefined>;
    /**
     * Applies the files to the player. With `flatten` (some track came as segments) `fileTracks[i]` is the track of
     * `files[i]`: the segments of one track share it, and each requested track keeps its own.
     */
    applySubtitles: (
        files: SerializedFile[],
        flatten: boolean,
        syncWithAsbplayerId?: string,
        fileTracks?: number[]
    ) => Promise<void>;
    /** Blocking dialog: used when the user picked the tracks by hand. */
    reportInDialog: (message: string) => Promise<unknown>;
    /** Non-blocking notice: used by the auto-sync, which must not pause the video nor leave fullscreen. */
    reportNotice: (message: string) => void;
    /** Generation token captured when the load starts; false once another video took over. */
    isCurrent: () => boolean;
}

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e));

export const loadTracks = async (
    requests: TrackRequest[],
    deps: TrackLoaderDeps,
    options: { interactive: boolean; syncWithAsbplayerId?: string }
): Promise<LoadResult> => {
    const report = async (message: string) => {
        if (options.interactive) {
            await deps.reportInDialog(message);
        } else {
            deps.reportNotice(message);
        }
    };

    const files: SerializedFile[] = [];
    const fileTracks: number[] = [];
    let loadedRequests = 0;
    const failures: string[] = [];
    let requestedReal = 0;
    let loadedReal = 0;
    let flatten = false;

    for (const request of requests) {
        // '-' is the "no subtitle" placeholder: an empty file that cannot fail.
        const isReal = request.url !== '-';
        if (isReal) {
            ++requestedReal;
        }

        try {
            const loaded = await deps.subtitlesForUrl(request);
            if (loaded === undefined) {
                continue;
            }
            files.push(...loaded);
            // One track per loaded request, in order (without segments that is one file each, as before).
            fileTracks.push(...loaded.map(() => loadedRequests));
            ++loadedRequests;
            if (isReal) {
                ++loadedReal;
                flatten = flatten || typeof request.url === 'object';
            }
        } catch (e) {
            failures.push(`${request.label}: ${messageOf(e)}`);
            // Archivo vacío en su lugar: sin esto la pista siguiente sube de posición (el español quedaba como pista 0).
            files.push({ name: `${request.name}.${request.extension}`, base64: '' });
            // Y con su número de pista: si no, con segmentos `fileTracks` quedaba corrido respecto de `files` y la
            // pista siguiente caía en la 0, mezclada con la objetivo.
            fileTracks.push(loadedRequests);
            ++loadedRequests;
        }
    }

    if (!deps.isCurrent()) {
        return 'stale';
    }

    if (requestedReal > 0 && loadedReal === 0) {
        await report(`Data Sync failed: ${failures.join('; ') || 'no subtitle could be loaded'}`);
        return 'failed';
    }

    try {
        if (flatten) {
            await deps.applySubtitles(files, flatten, options.syncWithAsbplayerId, fileTracks);
        } else {
            await deps.applySubtitles(files, flatten, options.syncWithAsbplayerId);
        }
    } catch (e) {
        await report(`Data Sync failed: ${messageOf(e)}`);
        return 'failed';
    }

    if (failures.length > 0) {
        const message = `Some subtitles could not be loaded (the others were): ${failures.join('; ')}`;
        if (!options.interactive) {
            // Auto-sync: una pista secundaria que falla (suele ser una traducción de YouTube con 429) no tapa el
            // video con un aviso técnico en inglés; lo que sí cargó ya está aplicado.
            console.warn(`[Metheus] ${message}`);
            return 'synced';
        }
        await report(message);
        // A dialog the user is looking at must stay open to show the error; a notice has nothing left to do.
        return options.interactive ? 'failed' : 'synced';
    }

    return 'synced';
};
