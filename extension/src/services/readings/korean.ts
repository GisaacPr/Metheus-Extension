// Romanización revisada del coreano (2000), escrita según la pronunciación dentro de una palabra.
// No escribe el refuerzo (된소리): 학교 → hakgyo.

const BASE = 0xac00;
const LAST = 0xd7a3 - BASE;
const INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const INITIAL_RR = 'g,kk,n,d,tt,r,m,b,pp,s,ss,,j,jj,ch,k,t,p,h'.split(',');
const VOWEL_RR = 'a,ae,ya,yae,eo,e,yeo,ye,o,wa,wae,oe,yo,u,wo,we,wi,yu,eu,ui,i'.split(',');
// Finales en el orden de Unicode; las dobles van separadas en sus dos consonantes.
const FINALS = [
    ',ㄱ,ㄲ,ㄱㅅ,ㄴ,ㄴㅈ,ㄴㅎ,ㄷ,ㄹ,ㄹㄱ,ㄹㅁ,ㄹㅂ,ㄹㅅ,ㄹㅌ',
    'ㄹㅍ,ㄹㅎ,ㅁ,ㅂ,ㅂㅅ,ㅅ,ㅆ,ㅇ,ㅈ,ㅊ,ㅋ,ㅌ,ㅍ,ㅎ',
]
    .join(',')
    .split(',');
const FINAL_RR: Record<string, string> = { ㄱ: 'k', ㄴ: 'n', ㄷ: 't', ㄹ: 'l', ㅁ: 'm', ㅂ: 'p', ㅇ: 'ng' };
// Siete sonidos representativos para las finales simples.
const NEUTRAL: Record<string, string> = {
    ㄲ: 'ㄱ',
    ㅋ: 'ㄱ',
    ㅅ: 'ㄷ',
    ㅆ: 'ㄷ',
    ㅈ: 'ㄷ',
    ㅊ: 'ㄷ',
    ㅌ: 'ㄷ',
    ㅎ: 'ㄷ',
    ㅍ: 'ㅂ',
};
// Consonante + ㅎ (o ㅎ + consonante) → aspirada.
const ASPIRATED: Record<string, string> = {
    ㄱ: 'ㅋ',
    ㄲ: 'ㅋ',
    ㅋ: 'ㅋ',
    ㄷ: 'ㅌ',
    ㅅ: 'ㅌ',
    ㅆ: 'ㅌ',
    ㅊ: 'ㅌ',
    ㅌ: 'ㅌ',
    ㅈ: 'ㅊ',
    ㅂ: 'ㅍ',
    ㅍ: 'ㅍ',
};
const NASAL: Record<string, string> = { ㄱ: 'ㅇ', ㄷ: 'ㄴ', ㅂ: 'ㅁ' };
const VOWEL_I = 20; // ㅣ

interface Syllable {
    i: string; // inicial
    v: number; // índice de la vocal
    f: string; // final (0, 1 o 2 consonantes)
}

// Palatalización: ㄷ/ㅌ ante 이 (o 히) → ㅈ/ㅊ.
const palatal = (c: string, out: string, v: number) =>
    v === VOWEL_I && (c === 'ㄷ' || c === 'ㅌ') ? (out === 'ㄷ' ? 'ㅈ' : 'ㅊ') : out;

// Final reducida a ㄱㄴㄷㄹㅁㅂㅇ. ㄺ ante ㄱ queda en ㄹ (읽고 → 일고).
function neutral(f: string, next = ''): string {
    if (f.length === 2) {
        const [a, b] = [f[0], f[1]];
        f = a !== 'ㄹ' ? a : b === 'ㄱ' && next !== 'ㄱ' ? 'ㄱ' : b === 'ㅁ' ? 'ㅁ' : b === 'ㅍ' ? 'ㅂ' : 'ㄹ';
    }
    return NEUTRAL[f] ?? f;
}

// Reglas entre la final f y la inicial i de la sílaba siguiente (con vocal v).
function joint(f: string, i: string, v: number): [string, string] {
    if (f.endsWith('ㅎ')) {
        const rest = f.slice(0, -1);
        if ('ㄱㄷㅈ'.includes(i)) return [rest, ASPIRATED[i]]; // 좋다 → 조타
        if (i === 'ㅇ' || i === 'ㅅ') f = rest; // ㅎ muda: 좋아 → 조아, 많아 → 마나
    }
    // Enlace: la (última) final pasa a la sílaba siguiente.
    if (i === 'ㅇ' && f && f !== 'ㅇ') return [f.slice(0, -1), palatal(f.slice(-1), f.slice(-1), v)];
    if (i === 'ㅎ' && f) {
        let c = f.slice(-1);
        let rest = f.slice(0, -1);
        if (c === 'ㅅ' && rest) [c, rest] = [rest, '']; // ㄳ ㅄ: la ㅅ cae
        if (ASPIRATED[c]) return [rest, palatal(c, ASPIRATED[c], v)]; // 축하 → 추카, 밝히다 → 발키다
    }
    f = neutral(f, i);
    // ㄴ+ㄹ y ㄹ+ㄴ → ㄹㄹ (신라 → 실라, 설날 → 설랄); ㄹ tras otra consonante → ㄴ (종로 → 종노, 독립 → 독닙).
    if (i === 'ㄹ' && f === 'ㄴ') f = 'ㄹ';
    else if (i === 'ㄹ' && f && f !== 'ㄹ') i = 'ㄴ';
    else if (i === 'ㄴ' && f === 'ㄹ') i = 'ㄹ';
    // Nasalización: 합니다 → 함니다, 국물 → 궁물.
    if (i === 'ㄴ' || i === 'ㅁ') f = NASAL[f] ?? f;
    return [f, i];
}

export function romanizeKorean(word: string): string | null {
    const parts: (Syllable | string)[] = Array.from(word, (ch) => {
        const code = ch.charCodeAt(0) - BASE;
        if (ch.length !== 1 || code < 0 || code > LAST) return ch;
        return { i: INITIALS[Math.floor(code / 588)], v: Math.floor(code / 28) % 21, f: FINALS[code % 28] };
    });
    if (parts.every((p) => typeof p === 'string')) return null;
    let out = '';
    parts.forEach((s, k) => {
        if (typeof s === 'string') {
            out += s;
            return;
        }
        const next = parts[k + 1];
        if (typeof next === 'object') [s.f, next.i] = joint(s.f, next.i, next.v);
        else s.f = neutral(s.f);
        const prev = parts[k - 1];
        const liquid = s.i === 'ㄹ' && typeof prev === 'object' && prev.f === 'ㄹ'; // ㄹㄹ → ll
        out += (liquid ? 'l' : INITIAL_RR[INITIALS.indexOf(s.i)]) + VOWEL_RR[s.v] + (FINAL_RR[s.f] ?? '');
    });
    return out;
}
