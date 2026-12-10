/**
 * Opt-in timing marks for the dictionary hover path.
 *
 * Off by default (zero cost beyond one global lookup). Enable from the page/service-worker console with:
 *   globalThis.__METHEUS_DICT_TRACE__ = true
 * Every mark is printed as `[dict-trace] <label> <ms>`.
 */
const isDictionaryTraceEnabled = (): boolean => (globalThis as any).__METHEUS_DICT_TRACE__ === true;

/** Returns a function that logs the elapsed time when called. A no-op when tracing is disabled. */
export function traceStart(label: string): () => void {
    if (!isDictionaryTraceEnabled()) return noop;
    const t0 = performance.now();
    return () => {
        console.log(`[dict-trace] ${label} ${(performance.now() - t0).toFixed(1)}ms`);
    };
}

const noop = () => undefined;
