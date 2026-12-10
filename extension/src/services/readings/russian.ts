/**
 * Acento ruso en subtítulos: pone la tilde (U+0301) tras la vocal tónica (молоко́, ру́ки).
 *
 * Tabla: `public/readings/ru.json`, generada por `local/6_scripts/readings/build_ru_stress.mjs` (Wiktionary/kaikki
 * filtrado por el corpus de subtítulos). Formato: {"v":1,"s":{"<n>":"<palabras>"}}; `s[n]` = formas en minúsculas,
 * con ё escrita como е, cuya n-ésima vocal (аеёиоуыэюя, 1 = primera) es la tónica. Van ordenadas y separadas por
 * espacio, y cada una empieza con una letra (a = 0, b = 1, ...) que dice cuántos caracteres comparte con la anterior:
 * "aмолока fо" = молока, молоко. Las formas ambiguas (ру́ки/руки́, за́мок/замо́к) no están: mejor sin marca que mal puesta.
 */

export interface RuStressTable {
    /** Forma en minúsculas (ё como е) → posición 1-based de la vocal tónica. */
    stress: Map<string, number>;
}

const ACUTE = '\u0301';
const VOWELS = 'аеёиоуыэюя';
const WORD = /^[а-яё]+(?:-[а-яё]+)*$/;
// Partículas átonas tras guion: en "что-либо" el acento no va en либо.
const UNSTRESSED_PARTS = new Set(['либо', 'нибудь', 'таки']);
const isVowel = (c: string) => VOWELS.includes(c.toLowerCase());

export function parseRuStress(json: unknown): RuStressTable {
    const stress = new Map<string, number>();
    const { v, s } = (json ?? {}) as { v?: unknown; s?: unknown };
    if (v !== 1 || !s || typeof s !== 'object') return { stress };
    for (const [pos, list] of Object.entries(s)) {
        if (typeof list !== 'string') continue;
        let prev = '';
        for (const item of list.split(' ')) {
            if (!item) continue;
            prev = prev.slice(0, item.charCodeAt(0) - 97) + item.slice(1);
            stress.set(prev, Number(pos));
        }
    }
    return { stress };
}

/**
 * La palabra tal cual (mismas letras y mayúsculas) con la tilde tras la vocal tónica, o null si no es cirílica, es
 * monosílaba, ya lleva tilde o ё, o no está en la tabla (desconocida o ambigua).
 */
export function stressRussian(word: string, table: RuStressTable): string | null {
    const lower = word.toLowerCase();
    if (!WORD.test(lower) || lower.includes('ё') || [...lower].filter(isVowel).length < 2) return null;
    const pos = table.stress.get(lower);
    if (pos !== undefined) return mark(word, pos);
    if (!lower.includes('-')) return null;
    // Compuesto que no está entero: cada parte por su cuenta (Санкт-Петербу́рг).
    let changed = false;
    const parts = word.split('-').map((part, i) => {
        const p = table.stress.get(part.toLowerCase());
        if (p === undefined || (i > 0 && UNSTRESSED_PARTS.has(part.toLowerCase()))) return part;
        changed = true;
        return mark(part, p);
    });
    return changed ? parts.join('-') : null;
}

function mark(word: string, pos: number): string {
    let n = 0;
    for (let i = 0; i < word.length; i++) {
        if (isVowel(word[i]) && ++n === pos) return word.slice(0, i + 1) + ACUTE + word.slice(i + 1);
    }
    return word;
}
