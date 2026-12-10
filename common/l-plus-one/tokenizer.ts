/**
 * Articulos y pronombres elididos que Intl.Segmenter deja pegados a la palabra ("l'homme", "dell'anno",
 * "c'è"). Mismo patron que la web (Metheus `src/lib/vocabulary.ts` splitElisions): si divergen, una
 * palabra guardada en un lado no coincide en el otro. "aujourd'hui" y "quelqu'un" no se tocan.
 */
const ELISIONS: Record<string, RegExp> = {
    fr: /^(jusqu|lorsqu|puisqu|quoiqu|qu|[cdjlmnst])(['’])(\p{L}.*)$/iu,
    it: /^(dell|dall|nell|sull|coll|all|quest|quell|un|[cdlmnstv])(['’])(\p{L}.*)$/iu,
};

/**
 * Contracciones inglesas que el segmentador deja pegadas ("I'm", "you're", "we've", "they'll", "he'd"): la
 * palabra queda sola y la terminacion es un signo. Antes "I'm" se guardaba como "i'm", desconocida aunque
 * "I" fuera conocida (2026-11-19). "don't" y "it's" no se tocan: sus formas ya estan guardadas asi.
 */
const CONTRACTIONS: Record<string, RegExp> = {
    en: /^(\p{L}+)(['’](?:m|re|ve|ll|d))$/iu,
};

/** Separa la elision ("l'") como signo y deja la palabra ("homme") como token propio. */
export function splitElisions<T extends { text: string; isWord: boolean }>(
    tokens: T[],
    language: string
): { text: string; isWord: boolean }[] {
    const lang = String(language || '')
        .toLowerCase()
        .split(/[-_]/)[0];
    const pattern = ELISIONS[lang];
    const contraction = CONTRACTIONS[lang];
    if (!pattern && !contraction) return tokens;
    const out: { text: string; isWord: boolean }[] = [];
    for (const token of tokens) {
        const m = token.isWord && pattern ? pattern.exec(token.text) : null;
        const c = token.isWord && contraction ? contraction.exec(token.text) : null;
        if (m) out.push({ text: m[1] + m[2], isWord: false }, { text: m[3], isWord: true });
        else if (c) out.push({ text: c[1], isWord: true }, { text: c[2], isWord: false });
        else out.push(token);
    }
    return out;
}

/**
 * Idiomas cuyas palabras se guardan sin acentos ("café" -> "cafe"): solo el inglés (`language === 'en'`, o sin
 * idioma). La web guarda las palabras tal cual ("café"): quien busca una palabra de este idioma en el
 * vocabulario de la web tiene que probar las dos formas (ver `metheus-sync` `_equivalentKey`).
 */
export function stripsAccents(language?: string): boolean {
    return !language || language === 'en';
}

/** La palabra sin acentos ni diéresis ("café" -> "cafe", "naïve" -> "naive"). */
export function foldAccents(word: string): string {
    return word.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * E-M3 FIX: Normalize a word for comparison.
 * Only strip diacritics for English — other languages use accents semantically
 * (e.g. Spanish: año ≠ ano, French: résumé ≠ resume)
 */
export function normalizeWord(word: string, language?: string): string {
    const lower = word.toLowerCase().trim();
    // Only strip diacritics for English where accents are uncommon
    return stripsAccents(language) ? foldAccents(lower) : lower;
}
