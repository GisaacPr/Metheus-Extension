import { foldAccents, stripsAccents } from '@metheus/common/l-plus-one';

/**
 * Inglés con y sin acentos entre la extensión y la web. La extensión guarda las palabras inglesas sin acentos
 * ("en:cafe", `normalizeWord`) y la web tal cual ("en:café"): una palabra marcada en un lado aparecía nueva en el
 * otro. Las claves guardadas no cambian; quien busca prueba también la otra forma.
 */

const NON_ASCII = /[^\u0000-\u007f]/;

/**
 * `key` sin acentos ("en:café" -> "en:cafe") cuando su idioma se guarda sin acentos en la extensión y la clave
 * lleva alguno; si no, null. Solo el inglés: los demás idiomas conservan los acentos en los dos lados.
 */
export function accentFoldedKey(key: string): string | null {
    if (!NON_ASCII.test(key)) return null;
    const colon = key.indexOf(':');
    if (colon <= 0 || !stripsAccents(key.slice(0, colon))) return null;
    const folded = foldAccents(key);
    return folded !== key ? folded : null;
}

/**
 * Map de palabras ("language:word") que además sabe qué claves con acentos se escriben igual sin ellos
 * ("en:cafe" -> ["en:café"]). El índice se mantiene en cada set/delete/clear: solo entran las claves inglesas que
 * llevan algún acento, así que con 50.000 palabras cuesta casi nada.
 */
export class AccentIndexedMap<V> extends Map<string, V> {
    private readonly _accented = new Map<string, Set<string>>();

    constructor(entries?: Iterable<readonly [string, V]>) {
        super();
        if (entries) for (const [key, value] of entries) this.set(key, value);
    }

    override set(key: string, value: V): this {
        if (!super.has(key)) {
            const folded = accentFoldedKey(key);
            if (folded) {
                let keys = this._accented.get(folded);
                if (!keys) this._accented.set(folded, (keys = new Set()));
                keys.add(key);
            }
        }
        return super.set(key, value);
    }

    override delete(key: string): boolean {
        if (!super.delete(key)) return false;
        const folded = accentFoldedKey(key);
        const keys = folded ? this._accented.get(folded) : undefined;
        if (keys) {
            keys.delete(key);
            if (keys.size === 0) this._accented.delete(folded as string);
        }
        return true;
    }

    override clear(): void {
        super.clear();
        this._accented.clear();
    }

    /** Claves guardadas con acentos que sin ellos son `foldedKey` ("en:cafe" -> ["en:café"]). */
    accentedKeysOf(foldedKey: string): Iterable<string> {
        return this._accented.get(foldedKey) ?? [];
    }
}
