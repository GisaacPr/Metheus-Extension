/**
 * Ready-made translations of the expert definitions and examples: one package per language pair on the CDN
 * (`dictionaries/v2/tr/<source>-<target>/<chunk>.json.gz`, manifest `dictionaries/v2/tr/_manifest.json`).
 * Built by `local/5_pipelines/dictionaries/31_tr_pack.mjs`; see `local/1_docs/pipelines/dictionaries.md`.
 * Same format and keys as the web (Metheus/src/lib/dictionary/sense-translations.ts): change both together.
 *
 * Runs in the background (the CDN does not allow the page origins the popup lives in). The first word of a pair
 * downloads its chunk and leaves the rest downloading; everything stays in Cache Storage, so it works offline.
 * No package, no network or no Cache Storage: returns {} and translation goes on as before.
 */

/** 32-bit FNV-1a over UTF-16 units, base 36. Exact copy of `textKey` in 31_tr_pack.mjs and the web. */
export function textKey(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(36);
}

/** Chunk letter: A-Z by the first letter (accent removed); the rest, 8 by hash. Copy of `chunkOf` in 10_build_packages.mjs. */
export function chunkOf(key: string): string {
    const base = key.charAt(0).normalize('NFD').charAt(0).toUpperCase();
    if (base >= 'A' && base <= 'Z') return base;
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
    return `X${Math.abs(h) % 8}`;
}

type PairEntry = { pair: string; rev: number; chunks: Record<string, number> };
type Chunk = Map<string, Record<string, string>>;

const ROOT = 'https://cdn.metheus.app/file/metheus-assets/dictionaries/v2/tr';
const CACHE_NAME = 'metheus-dict-tr-v1';
const MANIFEST_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;
const lang = (code: string) => (code || '').split(/[-_]/)[0].toLowerCase();

let manifest: { at: number; data: Promise<Map<string, PairEntry> | null> } | null = null;
const chunks = new Map<string, Promise<Chunk | null>>();
const warmed = new Set<string>();

function getManifest(): Promise<Map<string, PairEntry> | null> {
    if (manifest && Date.now() - manifest.at < MANIFEST_TTL_MS) return manifest.data;
    const data = Promise.resolve()
        .then(() => fetch(`${ROOT}/_manifest.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) }))
        .then((res) => (res.ok ? res.json() : null))
        .then((list: PairEntry[] | null) => (Array.isArray(list) ? new Map(list.map((e) => [e.pair, e])) : null))
        .catch(() => null);
    // A failure is not kept: the next request tries again.
    manifest = { at: Date.now(), data };
    void data.then((m) => {
        if (!m) manifest = null;
    });
    return data;
}

const openCache = async (): Promise<Cache | null> => {
    try {
        return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
    } catch {
        return null;
    }
};

async function gunzipRows(res: Response): Promise<any[]> {
    const bytes = new Uint8Array(await res.arrayBuffer());
    const gz = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    const text = gz
        ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
        : new TextDecoder().decode(bytes);
    const rows = JSON.parse(text);
    return Array.isArray(rows) ? rows : [];
}

function loadChunk(entry: PairEntry, id: string): Promise<Chunk | null> {
    const url = `${ROOT}/${entry.pair}/${id}.json.gz?rev=${entry.rev}`;
    const hit = chunks.get(url);
    if (hit) return hit;
    const promise = (async () => {
        const cache = await openCache();
        let res = await cache?.match(url).catch(() => undefined);
        if (!res) {
            res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (!res.ok) return null;
            await cache?.put(url, res.clone()).catch(() => {});
        }
        const out: Chunk = new Map();
        for (const row of await gunzipRows(res)) if (row?.w && row.x) out.set(row.w, row.x);
        return out;
    })().catch(() => null);
    chunks.set(url, promise);
    void promise.then((c) => {
        if (!c) chunks.delete(url);
    });
    return promise;
}

/** Downloads the rest of the pair in the background (two at a time) and drops other revisions. */
async function warm(entry: PairEntry): Promise<void> {
    const key = `${entry.pair}@${entry.rev}`;
    if (warmed.has(key)) return;
    warmed.add(key);
    const ids = Object.keys(entry.chunks);
    let next = 0;
    const lane = async () => {
        for (let id; (id = ids[next++]); ) await loadChunk(entry, id);
    };
    await Promise.all([lane(), lane()]);
    const cache = await openCache();
    if (!cache) return;
    const mark = `/tr/${entry.pair}/`;
    for (const req of await cache.keys().catch(() => [] as readonly Request[])) {
        if (req.url.includes(mark) && !req.url.endsWith(`rev=${entry.rev}`)) await cache.delete(req);
    }
}

/** Package translations for `texts` of `word` (texts it does not have are left out). */
export async function packTranslations(
    sourceLang: string,
    targetLang: string,
    word: string,
    texts: readonly string[]
): Promise<Record<string, string>> {
    const source = lang(sourceLang);
    const target = lang(targetLang);
    const w = (word || '').trim().toLowerCase();
    if (!w || !texts.length || !source || source === 'auto' || source === target) return {};
    const entry = (await getManifest())?.get(`${source}-${target}`);
    const id = chunkOf(w);
    if (!entry?.chunks?.[id]) return {};
    const x = (await loadChunk(entry, id))?.get(w);
    void warm(entry);
    if (!x) return {};
    const out: Record<string, string> = {};
    for (const text of texts) {
        const found = x[textKey(text.trim())];
        if (found) out[text] = found;
    }
    return out;
}

/** Tests only. */
export function resetSenseTranslations(): void {
    manifest = null;
    chunks.clear();
    warmed.clear();
}
