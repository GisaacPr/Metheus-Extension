/**
 * Origins allowed to talk to the extension as "the Metheus web app".
 * Exact match on the parsed origin: substring checks let `evil-metheus.app` through.
 */
const TRUSTED_HOSTS = new Set(['metheus.app', 'www.metheus.app']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export const isTrustedMetheusOrigin = (urlOrOrigin: string | undefined | null): boolean => {
    if (!urlOrOrigin) return false;

    let parsed: URL;
    try {
        parsed = new URL(urlOrOrigin);
    } catch {
        return false;
    }

    if (parsed.protocol === 'https:' && TRUSTED_HOSTS.has(parsed.hostname)) return true;
    // Local development builds of the web app.
    return parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname);
};

/** Origin (scheme + host + port) of a sender, or undefined when it is not a trusted Metheus page. */
export const trustedSenderOrigin = (sender: { origin?: string; url?: string } | undefined): string | undefined => {
    const candidate = sender?.origin ?? sender?.url;
    if (!isTrustedMetheusOrigin(candidate)) return undefined;
    return new URL(candidate as string).origin;
};

/**
 * Channel for mined cards (their media and their ACKs). Stricter than `isTrustedMetheusOrigin`: any dev server on
 * localhost passes that one, but only the app the user configured may receive cards or confirm them.
 * - https://metheus.app / https://www.metheus.app always.
 * - A local origin only in development builds (`allowLocal`) and only the exact host:port of `configuredUrl`.
 */
export const isCardChannelOrigin = (
    urlOrOrigin: string | undefined | null,
    options: { configuredUrl?: string | null; allowLocal: boolean }
): boolean => {
    if (!isTrustedMetheusOrigin(urlOrOrigin)) return false;
    const origin = new URL(urlOrOrigin as string).origin;
    if (new URL(origin).protocol === 'https:') return true;
    if (!options.allowLocal || !options.configuredUrl) return false;
    try {
        return new URL(options.configuredUrl).origin === origin;
    } catch {
        return false;
    }
};

let localCardChannelAllowed = false;
/** Called once by the background with the build flag; false (production behaviour) until then. */
export const setLocalCardChannelAllowed = (allowed: boolean) => {
    localCardChannelAllowed = allowed;
};
export const isLocalCardChannelAllowed = () => localCardChannelAllowed;

const PRODUCTION_URL = 'https://metheus.app';

/**
 * Pages where the bridge content script runs. Production builds: only https on metheus.app. A development build
 * also runs on localhost/127.0.0.1 (any port, http or https). Never http on the production hosts.
 */
export const isBridgePageOrigin = (origin: string | undefined | null, allowLocal: boolean): boolean => {
    if (!origin) return false;
    let parsed: URL;
    try {
        parsed = new URL(origin);
    } catch {
        return false;
    }
    if (parsed.protocol === 'https:' && TRUSTED_HOSTS.has(parsed.hostname)) return true;
    return (
        allowLocal && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOCAL_HOSTS.has(parsed.hostname)
    );
};

/** Match patterns of the tabs that can host the bridge (same rule as `isBridgePageOrigin`). */
export const metheusTabUrlPatterns = (allowLocal: boolean): string[] => {
    const production = ['https://metheus.app/*', 'https://www.metheus.app/*'];
    return allowLocal
        ? [...production, 'http://localhost/*', 'https://localhost/*', 'http://127.0.0.1/*', 'https://127.0.0.1/*']
        : production;
};

/**
 * The web app the extension talks to. It is fixed to https://metheus.app: only a development build honours a
 * manually configured local host, and nothing a page sends can change it.
 */
export const resolveMetheusUrl = (configured: unknown, allowLocal: boolean): string => {
    if (typeof configured !== 'string' || configured.trim().length === 0) return PRODUCTION_URL;
    let parsed: URL;
    try {
        parsed = new URL(configured.trim());
    } catch {
        return PRODUCTION_URL;
    }
    if (parsed.protocol === 'https:' && TRUSTED_HOSTS.has(parsed.hostname)) return parsed.origin;
    if (allowLocal && parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname)) return parsed.origin;
    return PRODUCTION_URL;
};
