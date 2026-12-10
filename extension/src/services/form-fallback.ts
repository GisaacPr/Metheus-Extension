/**
 * Qué mostrar cuando la palabra no está tal cual en el diccionario (o está solo como forma de otra).
 *
 * El paquete v2 trae, además de las entradas, filas `{ w, lem: [lema, ...] }`: una forma conjugada o declinada
 * que apunta a su palabra base. Acá se siguen esas filas y, si no hay ninguna, se aplican las reglas que
 * dependen del idioma (partículas y terminaciones del coreano; partir en trozos conocidos en chino y japonés,
 * donde el corte del navegador no coincide con el diccionario).
 *
 * Copia de `Metheus/src/lib/dictionary/form-fallback.ts` (web): los dos archivos se cambian juntos. La referencia
 * con la que se midió la cobertura es `local/5_pipelines/dictionaries/resolve.mjs`.
 */

type RawLookup = (word: string) => Promise<any[]>;

const MAX_LEMMAS = 3;
const MAX_PIECE = 8;
const NO_SPACES = new Set(['ja', 'zh']);

/** Fila que solo dice "esta forma es de tal lema" (no tiene definiciones propias). */
export function isFormStub(entry: any): boolean {
    return Array.isArray(entry?.lem) && (!Array.isArray(entry.d) || entry.d.length === 0);
}

/**
 * Lema del que `word` es forma ("studies" -> "study"), para pintar una forma sin estado propio con el estado de
 * su lema. Solo si es sobre todo una forma: sin entradas propias, o marcada `first` ("saw" -> "see").
 * `raw`: las filas del diccionario para `word`, tal cual.
 */
export function formLemma(word: string, raw: any[]): string | null {
    const stubs = raw.filter(isFormStub);
    if (stubs.length === 0) return null;
    if (raw.some((e) => !isFormStub(e)) && !stubs.some((e) => e.first)) return null;
    const self = word.toLowerCase();
    const lemma = stubs
        .flatMap((e) => e.lem as unknown[])
        .find((l): l is string => typeof l === 'string' && l.length > 0 && l.toLowerCase() !== self);
    return lemma ?? null;
}

/** Partículas y terminaciones de la cópula que se pegan a un sustantivo o pronombre en coreano, de mayor a menor. */
const KO_SUFFIXES = [
    '에서부터',
    '으로부터',
    '이라고는',
    '에게서',
    '한테서',
    '으로서',
    '으로써',
    '이라도',
    '이라고',
    '이라는',
    '입니다',
    '이에요',
    '이었다',
    '에서는',
    '에서도',
    '에게는',
    '에게도',
    '한테는',
    '한테도',
    '으로는',
    '으로도',
    '까지는',
    '까지도',
    '부터는',
    '보다는',
    '입니까',
    '인가요',
    '처럼',
    '에서',
    '에게',
    '한테',
    '께서',
    '으로',
    '부터',
    '까지',
    '보다',
    '마다',
    '조차',
    '밖에',
    '이나',
    '이랑',
    '라도',
    '라고',
    '라는',
    '이다',
    '예요',
    '이야',
    '이죠',
    '이고',
    '이면',
    '인데',
    '에는',
    '에도',
    '과는',
    '와는',
    '로는',
    '로도',
    '들은',
    '들이',
    '들을',
    '들의',
    '들도',
    '만은',
    '만이',
    '만을',
    '하고',
    '은',
    '는',
    '이',
    '가',
    '을',
    '를',
    '의',
    '에',
    '도',
    '만',
    '와',
    '과',
    '랑',
    '로',
    '께',
    '나',
    '요',
    '야',
    '죠',
    '들',
    '인',
];

/** Terminaciones verbales frecuentes en el habla que la tabla de formas no trae. Se prueba raíz + 다. */
const KO_VERB_ENDINGS = [
    '었습니다',
    '았습니다',
    '겠습니다',
    '습니다',
    '었어요',
    '았어요',
    '었더니',
    '았더니',
    '었는데',
    '았는데',
    '는데요',
    '입니까',
    '습니까',
    '었다',
    '았다',
    '는데',
    '는지',
    '나요',
    '네요',
    '지만',
    '지요',
    '다고',
    '다는',
    '다면',
    '려고',
    '으면',
    '으니',
    '어요',
    '아요',
    '어서',
    '아서',
    '을까',
    '을게',
    '거나',
    '도록',
    '면서',
    '잖아',
    '지',
    '고',
    '니',
    '면',
    '서',
    '게',
    '자',
    '러',
    '네',
    '죠',
    '기',
    '는',
    '던',
];

const KO_RIEUL_ENDINGS = ['게요', '까요', '래요', '게', '까', '래', '수록', '거예요', '거야'];

/** Base de una palabra coreana con partícula o terminación, si esa base está en el diccionario. */
export async function koreanStem(token: string, known: (word: string) => Promise<boolean>): Promise<string | null> {
    for (const ending of KO_VERB_ENDINGS) {
        if (token.length <= ending.length || !token.endsWith(ending)) continue;
        const verb = `${token.slice(0, -ending.length)}다`;
        if (await known(verb)) return verb;
    }
    // -ㄹ게요, -ㄹ까요, -ㄹ래요: la ㄹ se pega a la última sílaba de la raíz (갈게요 = 가 + ㄹ게요; 걸게요 = 걸 + 게요).
    for (const ending of KO_RIEUL_ENDINGS) {
        if (token.length <= ending.length || !token.endsWith(ending)) continue;
        const stem = token.slice(0, -ending.length);
        const code = stem.charCodeAt(stem.length - 1) - 0xac00;
        if (code < 0 || code > 11171 || code % 28 !== 8) continue;
        const bare = stem.slice(0, -1) + String.fromCharCode(0xac00 + code - 8);
        for (const verb of [`${bare}다`, `${stem}다`]) if (await known(verb)) return verb;
    }
    for (const a of KO_SUFFIXES) {
        if (token.length <= a.length || !token.endsWith(a)) continue;
        const stem = token.slice(0, -a.length);
        if (await known(stem)) return stem;
        for (const b of KO_SUFFIXES) {
            if (stem.length <= b.length || !stem.endsWith(b)) continue;
            const inner = stem.slice(0, -b.length);
            if (await known(inner)) return inner;
        }
    }
    return null;
}

/** Parte un texto sin espacios en los trozos conocidos más largos. null si algún trozo no se conoce. */
export async function splitKnown(text: string, known: (word: string) => Promise<boolean>): Promise<string[] | null> {
    const pieces: string[] = [];
    for (let i = 0; i < text.length; ) {
        let length = 0;
        // El texto entero ya se buscó y no está: el primer trozo tiene que ser más corto.
        const max = Math.min(MAX_PIECE, text.length - i, i === 0 ? text.length - 1 : MAX_PIECE);
        for (let len = max; len >= 1; len--) {
            if (await known(text.slice(i, i + len))) {
                length = len;
                break;
            }
        }
        if (!length) return null;
        pieces.push(text.slice(i, i + length));
        i += length;
    }
    return pieces;
}

/** Entradas propias de la palabra y, si es una forma, las de su lema (marcadas con `formOf`). */
async function ownAndLemma(word: string, lookup: RawLookup): Promise<any[]> {
    const raw = await lookup(word);
    const own = raw.filter((e) => !isFormStub(e));
    const stubs = raw.filter(isFormStub);
    const lemmas = Array.from(new Set(stubs.flatMap((e) => e.lem as string[]))).slice(0, MAX_LEMMAS);
    const viaLemma: any[] = [];
    for (const lemma of lemmas) {
        for (const entry of await lookup(lemma)) {
            if (!isFormStub(entry)) viaLemma.push({ ...entry, formOf: word });
        }
    }
    // `first`: la forma es sobre todo una conjugación ("saw" es antes "see" que una sierra): la palabra base va primero.
    // Lo mismo si la palabra base es mucho más básica (3 niveles o más): el italiano "fu" es antes "fue" (essere, A1)
    // que "difunto" (B2).
    const level = (list: any[]) => Math.min(...list.map((e) => CEFR.indexOf(String(e.lvl))).filter((i) => i >= 0), 9);
    const lemmaFirst = stubs.some((e) => e.first) || (own.length > 0 && level(own) - level(viaLemma) >= 3);
    return lemmaFirst ? [...viaLemma, ...own] : [...own, ...viaLemma];
}

const CEFR = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

/** Japonés: formas て/た/ない/ます/pasiva de verbos y adjetivos, con sus posibles formas de diccionario. */
const JA_RULES: [string, string[]][] = [
    ['かったです', ['い']],
    ['くなかった', ['い']],
    ['かった', ['い']],
    ['くない', ['い']],
    ['くて', ['い']],
    ['ませんでした', ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む']],
    ['ました', ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む']],
    ['ません', ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む']],
    ['ます', ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む']],
    ['られた', ['る']],
    ['なかった', ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む']],
    ['ない', ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む']],
    ['れた', ['う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む', 'る']],
    ['って', ['う', 'つ', 'る']],
    ['った', ['う', 'つ', 'る']],
    ['んで', ['む', 'ぶ', 'ぬ']],
    ['んだ', ['む', 'ぶ', 'ぬ']],
    ['いて', ['く']],
    ['いた', ['く']],
    ['いで', ['ぐ']],
    ['いだ', ['ぐ']],
    ['して', ['す', 'する']],
    ['した', ['す', 'する']],
    ['て', ['る']],
    ['た', ['る']],
];
// Las formas ない/ます/れた cambian la última sílaba de la raíz (取ら-ない, 取り-ます): se vuelve a la columna う.
const JA_STEM_VOWEL: Record<string, string> = {
    わ: 'う',
    か: 'く',
    が: 'ぐ',
    さ: 'す',
    た: 'つ',
    な: 'ぬ',
    ば: 'ぶ',
    ま: 'む',
    ら: 'る',
    い: 'う',
    き: 'く',
    ぎ: 'ぐ',
    し: 'す',
    ち: 'つ',
    に: 'ぬ',
    び: 'ぶ',
    み: 'む',
    り: 'る',
};

/** Forma de diccionario de un verbo o adjetivo japonés conjugado, si está en el diccionario. */
async function japaneseBase(token: string, known: (word: string) => Promise<boolean>): Promise<string | null> {
    for (const [ending, bases] of JA_RULES) {
        if (token.length <= ending.length || !token.endsWith(ending)) continue;
        const stem = token.slice(0, -ending.length);
        const candidates = bases.map((b) => stem + b);
        const last = stem.slice(-1);
        if (JA_STEM_VOWEL[last]) candidates.push(stem.slice(0, -1) + JA_STEM_VOWEL[last]);
        for (const candidate of candidates) if (await known(candidate)) return candidate;
    }
    return null;
}

/**
 * Busca `word` y resuelve formas: entradas propias primero, después las del lema. Si no hay nada, reglas
 * del idioma. Las entradas que llegan por una forma llevan `formOf` (la palabra tal como estaba escrita).
 */
export async function lookupWithForms(word: string, language: string, lookup: RawLookup): Promise<any[]> {
    const direct = await ownAndLemma(word, lookup);
    if (direct.length > 0) return direct;

    const known = async (w: string) => (await lookup(w)).length > 0;

    // Posesivo inglés: "commitment's" -> commitment, "parents'" -> parents. Las contracciones (I'm, don't)
    // ya vienen como filas de formas en el paquete.
    if (language === 'en') {
        const base = word.replace(/['’]s$/i, '').replace(/(s)['’]$/i, '$1');
        if (base && base !== word) {
            const found = await ownAndLemma(base, lookup);
            if (found.length > 0) return found.map((e) => ({ ...e, formOf: word }));
        }
    }

    if (language === 'ko') {
        const stem = await koreanStem(word, known);
        if (stem) return (await ownAndLemma(stem, lookup)).map((e) => ({ ...e, formOf: word }));
    }

    if (language === 'ja') {
        const base = await japaneseBase(word, known);
        if (base) return (await ownAndLemma(base, lookup)).map((e) => ({ ...e, formOf: word }));
    }

    if (NO_SPACES.has(language) && word.length > 1) {
        const pieces = await splitKnown(word, known);
        if (pieces) {
            const out: any[] = [];
            for (const piece of pieces) {
                for (const entry of await ownAndLemma(piece, lookup)) out.push({ ...entry, formOf: word });
            }
            return out;
        }
    }
    return [];
}
