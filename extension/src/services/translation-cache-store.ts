import { v4 as uuidv4 } from 'uuid';
import type { Table } from 'dexie';
import { db } from './db/dictionary-db';

/**
 * Caches de traduccion y de hover (tablas de MetheusDictionaries).
 *
 * Viven en la base de la extension. Un content script que abre Dexie la crea en el IndexedDB del SITIO
 * (youtube.com, netflix.com): cache distinta por sitio y una base vacia de diccionarios en el storage
 * ajeno. Por eso, fuera del contexto de la extension, se leen y escriben pidiendoselo al background
 * (comando 'translation-cache', atendido por DictionaryMessageHandler).
 */

export const TRANSLATION_CACHE_TABLES = [
    'definitionTranslationCache',
    'phraseTranslationCache',
    'hoverLexemeCache',
    'hoverContextCache',
] as const;
export type TranslationCacheTable = (typeof TRANSLATION_CACHE_TABLES)[number];

const isTranslationCacheTable = (value: unknown): value is TranslationCacheTable =>
    typeof value === 'string' && (TRANSLATION_CACHE_TABLES as readonly string[]).includes(value);

const DICTIONARY_DB_NAME = 'MetheusDictionaries';

// Mismo criterio que MetheusDictionaryService._isExtensionContext.
function inExtensionContext(): boolean {
    try {
        if (typeof browser !== 'undefined' && browser.tabs) return true;
        if (typeof window === 'undefined') return true;
        return (
            window.location.protocol.startsWith('chrome-extension:') ||
            window.location.protocol.startsWith('moz-extension:')
        );
    } catch {
        return false;
    }
}

const table = (name: TranslationCacheTable) => db[name] as unknown as Table<{ key: string }, string>;

async function readLocal(name: TranslationCacheTable, key: string): Promise<unknown> {
    try {
        return await table(name).get(key);
    } catch {
        return undefined;
    }
}

async function writeLocal(name: TranslationCacheTable, entry: { key: string }): Promise<void> {
    try {
        await table(name).put(entry);
    } catch (e) {
        console.warn(`[TranslationCache] Failed to write ${name}:`, e);
    }
}

let pageOriginCleanupDone = false;

/**
 * Versiones anteriores creaban MetheusDictionaries en el IndexedDB del sitio desde el content script.
 * Esa copia nunca tuvo diccionarios (viven en el background): se borra una vez por carga de pagina.
 */
function dropPageOriginCopy(): void {
    if (pageOriginCleanupDone) return;
    pageOriginCleanupDone = true;
    try {
        if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return;
        indexedDB
            .databases()
            .then((list) => {
                if (list.some((info) => info.name === DICTIONARY_DB_NAME)) {
                    indexedDB.deleteDatabase(DICTIONARY_DB_NAME);
                }
            })
            .catch(() => undefined);
    } catch {
        // Sin IndexedDB en la pagina: nada que limpiar.
    }
}

async function viaBackground(payload: Record<string, unknown>): Promise<unknown> {
    dropPageOriginCopy();
    try {
        return await browser.runtime.sendMessage({
            sender: 'metheus-client',
            message: { command: 'translation-cache', messageId: uuidv4(), ...payload },
        });
    } catch {
        // Background dormido o contexto invalidado: se comporta como un fallo de cache.
        return undefined;
    }
}

export async function getTranslationCache<T>(name: TranslationCacheTable, key: string): Promise<T | undefined> {
    const value = inExtensionContext()
        ? await readLocal(name, key)
        : await viaBackground({ op: 'get', table: name, key });
    return (value ?? undefined) as T | undefined;
}

export async function putTranslationCache<T extends { key: string }>(
    name: TranslationCacheTable,
    entry: T
): Promise<void> {
    if (inExtensionContext()) {
        await writeLocal(name, entry);
        return;
    }
    await viaBackground({ op: 'put', table: name, entry });
}

/** Lado background del comando 'translation-cache'. Solo acepta las cuatro tablas de cache. */
export async function handleTranslationCacheMessage(message: {
    op?: unknown;
    table?: unknown;
    key?: unknown;
    entry?: unknown;
}): Promise<unknown> {
    if (!isTranslationCacheTable(message.table)) return null;
    if (message.op === 'get' && typeof message.key === 'string') {
        return (await readLocal(message.table, message.key)) ?? null;
    }
    const entry = message.entry as { key?: unknown } | undefined;
    if (message.op === 'put' && entry && typeof entry.key === 'string') {
        await writeLocal(message.table, entry as { key: string });
        return true;
    }
    return null;
}
