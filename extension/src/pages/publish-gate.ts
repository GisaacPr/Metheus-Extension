/**
 * Decides when the YouTube page script (re)publishes the subtitle tracks of the current video.
 *
 * It is polled every 500 ms and on YouTube's SPA events, so it must guarantee:
 *  - one attempt at a time, and a NEW attempt (another video, or an explicit request) invalidates the old one: the old
 *    one is told through `isCurrent()` and must not dispatch its result;
 *  - an attempt that never answers is abandoned after `timeoutMs`;
 *  - a video whose publishing keeps failing is retried with exponential backoff and at most `maxAttempts` times,
 *    instead of every poll tick forever (each failed attempt also dispatches an error to the UI).
 */
interface PublishGateOptions {
    inferVideoId: () => string | undefined;
    /** Resolves the id it published, or undefined when it failed. `isCurrent` turns false once superseded. */
    publish: (isCurrent: () => boolean) => Promise<string | undefined>;
    timeoutMs?: number;
    maxAttempts?: number;
    backoffBaseMs?: number;
    now?: () => number;
    onError?: (error: unknown) => void;
}

interface PublishGate {
    check(): Promise<void>;
    /** An explicit request published `videoId` itself: supersedes any automatic attempt in flight. */
    markPublished(videoId: string | undefined): void;
    /** Supersedes the automatic attempt in flight, if any. */
    supersede(): void;
}

export const createPublishGate = (options: PublishGateOptions): PublishGate => {
    const timeoutMs = options.timeoutMs ?? 45_000;
    const maxAttempts = options.maxAttempts ?? 4;
    const backoffBaseMs = options.backoffBaseMs ?? 2_000;
    const now = options.now ?? Date.now;

    let generation = 0;
    let lastPublished: string | undefined;
    let inFlight: { videoId: string; generation: number } | undefined;
    const attempts = new Map<string, { count: number; notBefore: number }>();

    const withTimeout = (promise: Promise<string | undefined>) =>
        new Promise<string | undefined>((resolve) => {
            const timer = setTimeout(() => resolve(undefined), timeoutMs);
            promise.then(
                (value) => {
                    clearTimeout(timer);
                    resolve(value);
                },
                (error) => {
                    clearTimeout(timer);
                    options.onError?.(error);
                    resolve(undefined);
                }
            );
        });

    return {
        async check() {
            const videoId = options.inferVideoId();
            if (!videoId || lastPublished === videoId) {
                return;
            }

            if (inFlight?.videoId === videoId && inFlight.generation === generation) {
                return;
            }

            const state = attempts.get(videoId) ?? { count: 0, notBefore: 0 };
            if (state.count >= maxAttempts || now() < state.notBefore) {
                return;
            }

            const mine = ++generation;
            inFlight = { videoId, generation: mine };
            attempts.set(videoId, { count: state.count + 1, notBefore: now() + backoffBaseMs * 2 ** state.count });

            const published = await withTimeout(options.publish(() => mine === generation));

            if (mine !== generation) {
                // Superseded while it ran (another video or an explicit request): its outcome is not ours to record.
                return;
            }

            inFlight = undefined;
            if (published === videoId) {
                lastPublished = published;
                attempts.delete(videoId);
            }
        },
        markPublished(videoId) {
            ++generation;
            inFlight = undefined;
            lastPublished = videoId;
        },
        supersede() {
            ++generation;
            inFlight = undefined;
        },
    };
};
