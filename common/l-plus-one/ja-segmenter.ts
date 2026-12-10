/**
 * Segmentador japones. Intl.Segmenter('ja') (ICU) corta mal el kana: "ありま|すか", "ご|ざ|い|ます",
 * "食|べ|ま|した". Los tramos de palabras japonesas que deja ICU se vuelven a cortar por el camino de menor
 * costo sobre `ja-lexicon.json` (formas de MeCab/ipadic sobre los subtitulos de la biblioteca: 98,6 % de
 * cortes que MeCab tambien hace, contra 90,8 % de ICU). Una palabra de ICU que el lexico no tiene y un katakana desconocido
 * entero tambien son candidatos, asi los compuestos raros no quedan letra por letra.
 *
 * Copia identica en Metheus `src/lib/ja-segmenter.ts`: si divergen, una palabra conocida guardada en un
 * lado no coincide en el otro. El lexico sale de `local/6_scripts/ja-segmenter/build_lexicon.py`.
 */
export interface JaLexicon {
    /** Costo por palabra: favorece palabras enteras ("だれ") sobre letras sueltas. */
    pen: number;
    /** Tope de costo de un compuesto de ICU (kanji/katakana) que el lexico no tiene ("中佐"). */
    icu: number;
    unk: number;
    w: Record<string, number>;
}

const JA_WORD = /^[ぁ-ゖァ-ヺー㐀-䶿一-鿿々〆ヶ]+$/;
const KATAKANA = /[ァ-ヺー]/;
// ICU acierta con compuestos de kanji y katakana; con hiragana pega particulas ("はだれ").
const NO_HIRAGANA = /^[^ぁ-ゖ]+$/;
const MAX_WORD = 12;

function segmentRun(run: string[], lexicon: JaLexicon): string[] {
    const s = run.join('');
    const n = s.length;
    const best = new Array<number>(n + 1).fill(Infinity);
    const back = new Array<number>(n + 1).fill(0);
    const icuEnd = new Map<number, number>();
    let pos = 0;
    for (const t of run) {
        icuEnd.set(pos, pos + t.length);
        pos += t.length;
    }
    best[0] = 0;
    for (let i = 0; i < n; i++) {
        if (best[i] === Infinity) continue;
        const relax = (j: number, cost: number) => {
            if (best[i] + cost + lexicon.pen < best[j]) {
                best[j] = best[i] + cost + lexicon.pen;
                back[j] = i;
            }
        };
        for (let j = i + 1; j <= Math.min(n, i + MAX_WORD); j++) {
            const cost = lexicon.w[s.slice(i, j)];
            if (cost !== undefined) relax(j, cost);
        }
        relax(i + 1, lexicon.unk);
        const icu = icuEnd.get(i);
        if (icu) {
            const word = s.slice(i, icu);
            const cost = lexicon.w[word] ?? lexicon.unk;
            relax(icu, NO_HIRAGANA.test(word) ? Math.min(cost, lexicon.icu) : cost);
        }
        let k = i;
        while (k < n && KATAKANA.test(s[k])) k++;
        if (k > i + 1) relax(k, lexicon.unk);
    }
    const out: string[] = [];
    for (let j = n; j > 0; j = back[j]) out.push(s.slice(back[j], j));
    return out.reverse();
}

/** Re-corta las palabras japonesas contiguas de `tokens` (salida de Intl.Segmenter). Otros idiomas, igual. */
export function segmentJapanese<T extends { text: string; isWord: boolean }>(
    tokens: T[],
    language: string,
    lexicon: JaLexicon | null
): { text: string; isWord: boolean }[] {
    if (
        !lexicon ||
        String(language || '')
            .toLowerCase()
            .split(/[-_]/)[0] !== 'ja'
    )
        return tokens;
    const out: { text: string; isWord: boolean }[] = [];
    let run: string[] = [];
    const flush = () => {
        if (run.length) for (const text of segmentRun(run, lexicon)) out.push({ text, isWord: true });
        run = [];
    };
    for (const token of tokens) {
        if (token.isWord && JA_WORD.test(token.text)) run.push(token.text);
        else {
            flush();
            out.push(token);
        }
    }
    flush();
    return out;
}
