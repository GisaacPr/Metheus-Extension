const latinLetter = 'a-z\\u00C0-\\u024F';

const nameRegex = (names: string) => new RegExp(`(?<![${latinLetter}])(?:${names})(?![${latinLetter}])`, 'i');

const legacyLanguageCodes: { [code: string]: string } = {
    iw: 'he',
    in: 'id',
    ji: 'yi',
    jw: 'jv',
    jpn: 'ja',
    eng: 'en',
    spa: 'es',
    fre: 'fr',
    fra: 'fr',
    ger: 'de',
    deu: 'de',
    ita: 'it',
    por: 'pt',
    chi: 'zh',
    zho: 'zh',
    cmn: 'zh',
    kor: 'ko',
    vie: 'vi',
    rus: 'ru',
    ara: 'ar',
    hin: 'hi',
    tur: 'tr',
    pol: 'pl',
    dut: 'nl',
    nld: 'nl',
    swe: 'sv',
    ind: 'id',
    gre: 'el',
    ell: 'el',
    hun: 'hu',
    lat: 'la',
    heb: 'he',
    tha: 'th',
    ukr: 'uk',
    cze: 'cs',
    ces: 'cs',
    dan: 'da',
    fin: 'fi',
    nor: 'no',
    nob: 'nb',
    rum: 'ro',
    ron: 'ro',
    may: 'ms',
    msa: 'ms',
    cat: 'ca',
    per: 'fa',
    fas: 'fa',
    bul: 'bg',
    hrv: 'hr',
    srp: 'sr',
    slo: 'sk',
    slk: 'sk',
};

// Sin \b: en JS solo ve letras ASCII, asi que "日本語" o "Русский" nunca coincidian. Se exige solo que no haya
// otra letra latina pegada ("English" si, "Englishman" no); en escrituras sin espacios basta que aparezca.
const languageNames: Array<[RegExp, string]> = [
    [nameRegex('japanese|日本語|にほんご'), 'ja'],
    [nameRegex('english|inglés|ingles|anglais|englisch'), 'en'],
    [nameRegex('spanish|español|espanol'), 'es'],
    [nameRegex('french|français|francais'), 'fr'],
    [nameRegex('german|deutsch'), 'de'],
    [nameRegex('italian|italiano'), 'it'],
    [nameRegex('portuguese|português|portugues'), 'pt'],
    [nameRegex('chinese|中文|汉语|漢語|國語|国语|普通话|普通話|mandarin'), 'zh'],
    [nameRegex('korean|한국어|조선말'), 'ko'],
    [nameRegex('vietnamese|tiếng việt|tieng viet'), 'vi'],
    [nameRegex('russian|русский'), 'ru'],
    [nameRegex('arabic|العربية'), 'ar'],
    [nameRegex('hindi|हिन्दी|हिंदी'), 'hi'],
    [nameRegex('turkish|türkçe|turkce'), 'tr'],
    [nameRegex('polish|polski'), 'pl'],
    [nameRegex('dutch|nederlands'), 'nl'],
    [nameRegex('swedish|svenska'), 'sv'],
    [nameRegex('indonesian|bahasa indonesia'), 'id'],
    [nameRegex('greek|ελληνικά|ελληνικα'), 'el'],
    [nameRegex('hungarian|magyar'), 'hu'],
    [nameRegex('latin|latina'), 'la'],
];

export const normalizeLangCode = (s?: string | null): string | undefined => {
    if (!s) return undefined;
    const raw = s.trim();
    if (!raw) return undefined;

    // 1) Direct BCP-47-ish values (take primary subtag)
    // e.g. "en", "en-US", "ja-JP", or translation tags like "es_from_en"
    const lower = raw.toLowerCase();
    const fromMatch = lower.match(/^(?<code>[a-z]{2,3})[-_]from[-_]/);
    if (fromMatch?.groups?.code) {
        return fromMatch.groups.code;
    }

    // "en-US", y tambien "pt_BR" (locale con guion bajo, como lo mandan algunas APIs).
    const direct = lower.match(/^(?<code>[a-z]{2,3})([-_][a-z0-9]{2,8})*$/)?.groups?.code;
    if (direct) {
        // Jellyfin/Emby y Plex mandan ISO 639-2 ("jpn", "spa") y YouTube usa codigos viejos ("iw" = hebreo):
        // sin esto la pista nunca coincidia con el idioma objetivo ("ja").
        return legacyLanguageCodes[direct] ?? direct;
    }

    // 2) Heuristic mapping from common visible names

    for (const [re, code] of languageNames) {
        if (re.test(raw)) return code;
    }

    return undefined;
};

/**
 * Idioma de un texto con el detector del navegador (`i18n.detectLanguage`, CLD). Antes se usaba la
 * libreria `languagedetect`: 253 kB de tablas de trigramas dentro del script de video, que se inyecta en
 * cada pagina y cada iframe de los sitios de streaming, y que ademas parseaba ese JSON al cargar.
 */
export const detectLanguage = async (text: string): Promise<string | undefined> => {
    if (!text || text.length < 20) return undefined;

    // `browser` lo inyecta WXT en el build; en tests puede no existir.
    const detect = typeof browser === 'undefined' ? undefined : browser.i18n?.detectLanguage;
    if (!detect) return undefined;

    try {
        const result = await detect(text);
        // Codigos BCP-47 ("es", "zh-CN"): se queda el idioma principal.
        return normalizeLangCode(result?.languages?.[0]?.language);
    } catch {
        return undefined;
    }
};

/**
 * Idioma de una linea por su escritura, cuando la escritura lo delata: kana -> ja, hangul -> ko, kanji/hanzi solos ->
 * zh, salvo que se estudie japones. Una linea japonesa sin kana ("大丈夫", "本当?", "先生!") no es china: tomada por
 * china se cortaba con el segmentador chino, se pintaba con el vocabulario chino (todo nuevo aunque se supiera) y
 * llevaba pinyin. Sin pistas de escritura: undefined (manda el idioma que se estudia).
 */
export const scriptLanguageOf = (text: string, targetLanguage?: string | null): string | undefined => {
    if (/[぀-ゟ゠-ヿ]/.test(text)) return 'ja';
    if (/[가-힯]/.test(text)) return 'ko';
    if (/[一-鿿]/.test(text)) return normalizeLangCode(targetLanguage) === 'ja' ? 'ja' : 'zh';
    return undefined;
};
