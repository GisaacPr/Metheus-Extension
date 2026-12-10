/**
 * Background: lecturas de líneas de subtítulo. Una copia de cada tabla en memoria (se carga la primera vez que se
 * pide ese idioma) y, en japonés, el kana del diccionario instalado para las palabras que la tabla no tiene.
 */
import { db } from '../db/dictionary-db';
import { furigana, JA_KANJI, japaneseReading, parseJaReadings, toHiragana, type JaReadingTable } from './japanese';
import { HAN, parseZhReadings, pinyinOf, type ZhReadingTable } from './chinese';
import { romanizeKorean } from './korean';
import { parseRuStress, stressRussian, type RuStressTable } from './russian';
import { readingLanguage, type LineReadings, type ReadingToken, type RubySeg } from './types';

const tables = new Map<string, Promise<unknown>>();
const dictKana = new Map<string, string | null>();

function loadTable<T>(lang: string, parse: (json: unknown) => T): Promise<T> {
    let table = tables.get(lang) as Promise<T> | undefined;
    if (!table) {
        const url = (browser.runtime.getURL as (path: string) => string)(`/readings/${lang}.json`);
        table = fetch(url)
            .then((r) => r.json())
            .then(parse);
        // Un fallo no queda guardado: la próxima línea lo vuelve a intentar.
        table.catch(() => tables.delete(lang));
        tables.set(lang, table);
    }
    return table;
}

/** Kana de la entrada del diccionario cuyo título es exactamente `word`, o null. */
async function dictionaryKana(word: string): Promise<string | null> {
    if (dictKana.has(word)) return dictKana.get(word)!;
    let kana: string | null = null;
    try {
        for (const raw of await db.lookup(word, 'ja')) {
            if (raw?.w !== word) continue;
            const first = String(raw?.lang?.kana ?? raw?.kana ?? '')
                .split(/[,、;／/]/)
                .map((k) => toHiragana(k.trim()))
                .find((k) => /^[ぁ-ゖー]+$/.test(k));
            if (first) {
                kana = first;
                break;
            }
        }
    } catch {
        kana = null;
    }
    if (dictKana.size > 5000) dictKana.clear();
    dictKana.set(word, kana);
    return kana;
}

async function japaneseLine(tokens: ReadingToken[], table: JaReadingTable): Promise<LineReadings> {
    const wordIdx = tokens.flatMap((t, i) => (t.w ? [i] : []));
    const words = wordIdx.map((i) => tokens[i].t);
    const out: LineReadings = tokens.map(() => null);
    for (let k = 0; k < words.length; k++) {
        if (!JA_KANJI.test(words[k])) continue;
        const reading = japaneseReading(words, k, table) ?? (await dictionaryKana(words[k]));
        if (reading) out[wordIdx[k]] = furigana(words[k], reading);
    }
    return out;
}

function chineseLine(tokens: ReadingToken[], table: ZhReadingTable): LineReadings {
    const all = pinyinOf(tokens.map((t) => t.t).join(''), table);
    let at = 0;
    return tokens.map((t) => {
        const chars = [...t.t];
        const py = all.slice(at, (at += chars.length));
        if (!t.w || !chars.some((c) => HAN.test(c))) return null;
        const segs: RubySeg[] = [];
        chars.forEach((c, i) => {
            if (py[i]) segs.push([c, py[i]]);
            else if (segs.length && !segs[segs.length - 1][1]) segs[segs.length - 1][0] += c;
            else segs.push([c]);
        });
        return segs;
    });
}

/** Lecturas de cada línea (tokens del colorizer). Idioma sin lecturas o tabla que no carga: todo null. */
export async function readingsForLines(language: string, lines: ReadingToken[][]): Promise<LineReadings[]> {
    const lang = readingLanguage(language);
    const empty = () => lines.map((line) => line.map(() => null));
    try {
        if (lang === 'ko') {
            return lines.map((line) =>
                line.map((t) => {
                    const roman = t.w ? romanizeKorean(t.t) : null;
                    return roman ? [[t.t, roman]] : null;
                })
            );
        }
        if (lang === 'ru') {
            const table = await loadTable<RuStressTable>('ru', parseRuStress);
            return lines.map((line) =>
                line.map((t) => {
                    const stressed = t.w ? stressRussian(t.t, table) : null;
                    return stressed ? [[stressed]] : null;
                })
            );
        }
        if (lang === 'zh') {
            const table = await loadTable<ZhReadingTable>('zh', parseZhReadings);
            return lines.map((line) => chineseLine(line, table));
        }
        if (lang === 'ja') {
            const table = await loadTable<JaReadingTable>('ja', parseJaReadings);
            const out: LineReadings[] = [];
            for (const line of lines) out.push(await japaneseLine(line, table));
            return out;
        }
    } catch (e) {
        console.warn('[Readings] failed', lang, e);
    }
    return empty();
}
