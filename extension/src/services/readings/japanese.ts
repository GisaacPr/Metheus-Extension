/**
 * Furigana. Tabla `public/readings/ja.json` (`local/6_scripts/readings/build_ja_readings.mjs`): la lectura de MeCab de
 * cada token del segmentador de la app, con excepciones por vecino (何で なん, 三人 にん). 97,6 % de acierto contra MeCab
 * en subtítulos que no entraron en la tabla. El furigana va solo sobre el kanji: 食べ = [食, た] + [べ].
 */
import type { RubySeg } from './types';

export interface JaReadingTable {
    w: Map<string, string>;
    n: Map<string, string>;
    p: Map<string, string>;
}

export const JA_KANJI = /[㐀-䶿一-鿿々〆ヶ]/;

export function parseJaReadings(json: unknown): JaReadingTable {
    const { w, n, p } = (json ?? {}) as Record<string, Record<string, string> | undefined>;
    const map = (o: Record<string, string> | undefined) => new Map(Object.entries(o ?? {}));
    return { w: map(w), n: map(n), p: map(p) };
}

/** Clase del vecino, igual que en el script: #k katakana, #c kanji, #h hiragana, #n número, #0 nada. */
function neighborClass(t: string | undefined): string {
    if (!t) return '#0';
    if (/^[ァ-ヺー]/.test(t)) return '#k';
    if (JA_KANJI.test(t[0])) return '#c';
    if (/^[ぁ-ゖ]/.test(t)) return '#h';
    if (/^[0-9０-９一二三四五六七八九十百千万]/.test(t)) return '#n';
    return '#x';
}

/** Lectura en hiragana de `words[i]` (palabras de la línea, sin signos) mirando sus vecinos, o null. */
export function japaneseReading(words: string[], i: number, table: JaReadingTable): string | null {
    const word = words[i];
    const prev = words[i - 1] ?? '';
    const next = words[i + 1] ?? '';
    return (
        table.n.get(`${word}>${next}`) ??
        table.p.get(`${prev}<${word}`) ??
        table.n.get(`${word}>${neighborClass(next)}`) ??
        table.p.get(`${neighborClass(prev)}<${word}`) ??
        table.w.get(word) ??
        null
    );
}

export const toHiragana = (s: string) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tramos de furigana: cada tramo de kanji lleva su parte de la lectura y el kana queda sin nada. Si el kana de la
 * palabra no calza con la lectura, la lectura va sobre la palabra entera.
 */
export function furigana(surface: string, reading: string): RubySeg[] | null {
    if (!JA_KANJI.test(surface) || !reading) return null;
    const runs = surface.match(/[㐀-䶿一-鿿々〆ヶ]+|[^㐀-䶿一-鿿々〆ヶ]+/g) ?? [];
    const pattern = runs.map((r) => (JA_KANJI.test(r) ? '(.+?)' : `(${escapeRegExp(toHiragana(r))})`)).join('');
    const match = new RegExp(`^${pattern}$`).exec(toHiragana(reading));
    if (!match) return [[surface, reading]];
    return runs.map((r, i) => (JA_KANJI.test(r) ? [r, match[i + 1]] : [r]));
}
