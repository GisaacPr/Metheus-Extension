/**
 * Pinyin. pinyin-pro lee la línea entera (contexto para los polifónicos: 银行 háng, 还 hái, 了解 liǎo) con las
 * correcciones de `public/readings/zh.json` (`local/6_scripts/readings/build_zh_readings.mjs`, pinyin estándar de
 * Wiktionary: 船长 zhǎng). pinyin-pro está hecho para simplificado: el tradicional se pasa antes carácter a carácter
 * (們 → 们; tabla del mismo archivo) y 著 se lee como 着 salvo en las palabras de zhù (著名, 顯著).
 */
import { customPinyin, pinyin } from 'pinyin-pro';

export interface ZhReadingTable {
    t2s: Map<string, string>;
}

export const HAN = /[㐀-䶿一-鿿豈-﫿]/;
const ZHU_NEXT = new Set([...'名作称稱述书書']);
const ZHU_PREV = new Set([...'显顯土原名论論编編专專卓昭巨遗遺']);

/** Lee el archivo y registra sus palabras en pinyin-pro (estado global de la librería: se llama una vez). */
export function parseZhReadings(json: unknown): ZhReadingTable {
    const { w, t } = (json ?? {}) as { w?: Record<string, string>; t?: string };
    if (w && typeof w === 'object') customPinyin(w);
    const chars = [...(typeof t === 'string' ? t : '')];
    const t2s = new Map<string, string>();
    for (let i = 0; i + 1 < chars.length; i += 2) t2s.set(chars[i], chars[i + 1]);
    return { t2s };
}

/** Pinyin de cada carácter de `text` (code points), '' donde no es han. */
export function pinyinOf(text: string, table: ZhReadingTable): string[] {
    const chars = [...text];
    const simplified = chars.map((c, i) => {
        if (c === '著') return ZHU_NEXT.has(chars[i + 1]) || ZHU_PREV.has(chars[i - 1]) ? c : '着';
        return table.t2s.get(c) ?? c;
    });
    const out = pinyin(simplified.join(''), { type: 'all' });
    // pinyin-pro devuelve un objeto por carácter; si no calza (otra versión), se alinea por origen.
    if (out.length === chars.length) return out.map((o, i) => (HAN.test(chars[i]) && o.isZh ? o.pinyin : ''));
    const result: string[] = new Array(chars.length).fill('');
    let k = 0;
    for (let i = 0; i < chars.length && k < out.length; i++) {
        while (k < out.length && out[k].origin !== simplified[i]) k++;
        if (k < out.length) result[i] = HAN.test(chars[i]) && out[k].isZh ? out[k].pinyin : '';
        k++;
    }
    return result;
}
