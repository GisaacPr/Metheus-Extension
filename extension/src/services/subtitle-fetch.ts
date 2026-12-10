/**
 * Downloads one subtitle resource for the content script (YouTube timedtext, Netflix IMSC, HLS WebVTT segments,
 * local files).
 *
 * The content script fetches with the page's origin, so a CDN that does not answer CORS for the site, a stale
 * YouTube `pot` token (YouTube answers 200 with an EMPTY body) or a network drop all end here. Every one of them
 * has to reach the user as an error: before, a rejected fetch was reported to the UI and then swallowed, the sync
 * carried on with zero files, and the dialog that showed the error was closed right away, so the subtitle just
 * never appeared.
 */

export class SubtitleFetchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SubtitleFetchError';
    }
}

interface FetchSubtitleOptions {
    /** HLS segments can legitimately be tiny; a whole track that comes back with no bytes cannot. */
    allowEmpty?: boolean;
    fetchImpl?: typeof fetch;
}

const describe = (url: string) => {
    try {
        const parsed = new URL(url, 'http://localhost');
        return parsed.protocol === 'blob:' || parsed.protocol === 'data:' ? parsed.protocol : parsed.host;
    } catch {
        return 'the subtitle host';
    }
};

/**
 * S-024: las URL de pistas las puede mandar la pagina (`asbplayer-synced-data`) y el contenido termina
 * pintado en la pagina como subtitulo. En Firefox el `fetch` del content script usa los permisos de host
 * de la extension: una pagina podia leer asi la API de Metheus o servicios de la maquina del usuario
 * (localhost, AnkiConnect). Esos hosts nunca sirven pistas de subtitulos.
 */
const BLOCKED_SUBTITLE_HOSTS = new Set(['metheus.app', 'www.metheus.app']);

const isLoopbackHost = (host: string): boolean => {
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (host === '0.0.0.0' || /^127(?:\.\d{1,3}){3}$/.test(host)) return true;
    // IPv6 (el parser de URL normaliza ::ffff:127.0.0.1 a [::ffff:7f00:1]).
    if (host === '[::1]' || host === '[::]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)) return true;
    return false;
};

const normalizeHost = (host: string) => host.toLowerCase().replace(/\.$/, '');

// Jellyfin, Plex, Emby o Stremio en la propia PC sirven la pagina y sus pistas desde localhost: ahi la
// pagina no gana nada leyendo su propio host. Solo se bloquea loopback cuando lo pide una pagina publica.
const currentPageHost = (): string => {
    try {
        return normalizeHost(globalThis.location?.hostname ?? '');
    } catch {
        return '';
    }
};

export const isBlockedSubtitleUrl = (url: string, pageHost: string = currentPageHost()): boolean => {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        const host = normalizeHost(parsed.hostname);
        return BLOCKED_SUBTITLE_HOSTS.has(host) || (isLoopbackHost(host) && !isLoopbackHost(normalizeHost(pageHost)));
    } catch {
        return false;
    }
};

export const fetchSubtitleBytes = async (url: string, options: FetchSubtitleOptions = {}): Promise<ArrayBuffer> => {
    const fetchImpl = options.fetchImpl ?? fetch;
    let response: Response;

    if (isBlockedSubtitleUrl(url)) {
        throw new SubtitleFetchError(`Subtitle download from ${describe(url)} is not allowed`);
    }

    try {
        response = await fetchImpl(url);
    } catch (e) {
        const reason = e instanceof Error && e.message ? e.message : String(e);
        throw new SubtitleFetchError(`Subtitle download from ${describe(url)} failed (${reason})`);
    }

    // S-024: una URL permitida puede redirigir a localhost; se mira a donde llego de verdad.
    if (typeof response.url === 'string' && response.url && isBlockedSubtitleUrl(response.url)) {
        throw new SubtitleFetchError(`Subtitle download from ${describe(url)} is not allowed`);
    }

    if (!response.ok) {
        throw new SubtitleFetchError(
            `Subtitle Retrieval failed with Status ${response.status}/${response.statusText}...`
        );
    }

    const buffer = await response.arrayBuffer();

    if (buffer.byteLength === 0 && !options.allowEmpty) {
        throw new SubtitleFetchError(`The subtitle track from ${describe(url)} came back empty`);
    }

    return buffer;
};
