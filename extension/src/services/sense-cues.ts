/**
 * Elegir la acepción por las palabras de alrededor.
 *
 * Cada acepción del diccionario v2 trae `cue`: palabras que suelen aparecer cerca cuando la palabra tiene ese
 * sentido ("bank": account, loan / river, boat). Acá se cuenta cuántas de esas palabras están en la frase.
 * Una pista exacta (o su plural: "key" ~ "keys") vale 1. Las pistas vienen en forma base y la frase trae formas
 * conjugadas, así que una pista larga también vale por su comienzo ("deposit" ~ "deposited"), pero solo medio
 * punto: a veces es otra palabra ("music" ~ "musical"). Copia de `Metheus/src/lib/dictionary/sense-cues.ts` (web): se cambian juntos.
 */

const CJK = /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}\p{sc=Hangul}]/u;

// NFD separa los acentos para quitarlos y NFC vuelve a unir lo demás. Sin NFC el coreano quedaba partido en
// letras sueltas (jamo) y "그" aparecía dentro de "그만".
const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase().trim();

/** Cuántas pistas de la acepción aparecen en las palabras de la frase (las parciales valen 0.5). */
export function cueHits(cues: readonly string[] | undefined, contextTokens: readonly string[]): number {
    if (!cues || cues.length === 0 || contextTokens.length === 0) return 0;
    const tokens = contextTokens.map(fold).filter(Boolean);
    let hits = 0;
    for (const raw of cues) {
        const cue = fold(raw);
        if (!cue) continue;
        if (CJK.test(cue)) {
            if (tokens.some((t) => t.includes(cue) || (cue.length > 1 && cue.includes(t) && t.length > 1))) hits++;
        } else if (tokens.some((t) => t === cue || (cue.length >= 3 && (t === `${cue}s` || t === `${cue}es`)))) {
            hits++;
        } else if (
            tokens.some(
                (t) =>
                    // Formas de la misma palabra: comparten el comienzo (al menos 4 letras y 3/4 de la más corta).
                    cue.length >= 5 &&
                    t.length >= 4 &&
                    sharedPrefix(t, cue) >= Math.max(4, Math.ceil(Math.min(t.length, cue.length) * 0.75))
            )
        ) {
            hits += 0.5;
        }
    }
    return hits;
}

function sharedPrefix(a: string, b: string): number {
    const max = Math.min(a.length, b.length);
    let i = 0;
    while (i < max && a[i] === b[i]) i++;
    return i;
}

type RankableSense = { cues?: string[]; viaForm?: boolean };

/**
 * Ordena las acepciones por las pistas presentes en la frase. En empate se respeta el orden del diccionario (de
 * más a menos frecuente) y sin ninguna pista no se reordena. Si la palabra tiene entrada propia, las acepciones
 * que llegan por ser forma de otra palabra ("cours" -> courir) pierden un cuarto de punto: en empate gana la
 * propia.
 */
export function rankSensesByCues<T extends RankableSense>(senses: readonly T[], contextTokens: readonly string[]): T[] {
    if (!senses || senses.length <= 1 || !contextTokens || contextTokens.length === 0) {
        return senses as T[];
    }
    const penalty = senses.some((s) => !s.viaForm) ? 0.25 : 0;
    const scored = senses.map((sense) => {
        const hits = cueHits(sense.cues, contextTokens);
        return { sense, hits, score: hits - (sense.viaForm ? penalty : 0) };
    });
    if (scored.every((s) => s.hits === 0)) return senses as T[];
    // Array.prototype.sort es estable: los empates conservan el orden del diccionario.
    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.sense);
}

// ── Elegir por la traducción de la línea ──
// La app traduce la línea al idioma del usuario y cada acepción v2 trae su traducción. Si en "I finally found my
// keys" la traducción dice "encontré", gana la acepción traducida "encontrar" y no "fundar". Medido con el banco de
// 10.000 frases reales (local/5_pipelines/dictionaries/23_bench_translate.mjs, que importa esta función): +3 a +10
// puntos sobre la primera acepción en 9 de 10 idiomas (coreano -2); decide en 37-67 % de las líneas.
const TRANSLATION_STOP = new Set(
    'el la los las un una unos unas de del al en y o que se lo le les su sus por para con sin es ser estar algo alguien como mas muy the of to in and or be is it something someone'.split(
        ' '
    )
);
const translationWords = (value: string) =>
    fold(value)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length >= 3 && !TRANSLATION_STOP.has(w));
// Raíz corta: "encontrar" y "encontré" comparten "encon" (mitad y algo de la palabra, mínimo 4 letras).
const translationStem = (w: string) => w.slice(0, Math.max(4, Math.ceil(w.length * 0.6)));

/**
 * Índice de la acepción cuya traducción aparece en la línea traducida (la que más palabras de su traducción
 * comparte; en empate, la primera). -1 si ninguna aparece: entonces no se toca el orden.
 */
export function pickSenseByTranslation(
    senseTranslations: readonly (string | undefined)[],
    translatedLine: string
): number {
    const line = translationWords(translatedLine);
    if (line.length === 0) return -1;
    const has = (w: string) => {
        const s = translationStem(w);
        return line.some((x) => x.startsWith(s) || (x.length >= 4 && w.startsWith(translationStem(x))));
    };
    let best = -1;
    let bestScore = 0;
    senseTranslations.forEach((t, i) => {
        const ws = [...new Set(translationWords(t || ''))];
        const score = ws.length ? ws.filter(has).length / ws.length : 0;
        if (score > bestScore) {
            best = i;
            bestScore = score;
        }
    });
    return best;
}
