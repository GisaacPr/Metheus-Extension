/**
 * Wiktionary REST API Provider
 * https://api.wikimedia.org/wiki/Core_REST_API
 *
 * Universal fallback — supports all 21 languages via Wiktionary editions.
 * Returns: definitions extracted from wiki content, etymology as linguisticData,
 *          part-of-speech mappings for Details tab.
 */

import { DictionaryEntry, DictionaryDefinition } from '../metheus-dictionary';
import { OnlineDictionaryProvider } from './types';

// Map our language codes to Wiktionary edition codes
const WIKI_LANG_MAP: Record<string, string> = {
    en: 'en',
    es: 'es',
    fr: 'fr',
    de: 'de',
    it: 'it',
    pt: 'pt',
    ja: 'ja',
    zh: 'zh',
    ko: 'ko',
    vi: 'vi',
    ru: 'ru',
    ar: 'ar',
    hi: 'hi',
    tr: 'tr',
    pl: 'pl',
    nl: 'nl',
    sv: 'sv',
    id: 'id',
    el: 'el',
    hu: 'hu',
    la: 'la',
};

const POS_RANK_MAP: Record<string, number> = {
    verb: 30,
    noun: 28,
    'proper noun': 27,
    adjective: 26,
    adverb: 25,
    pronoun: 20,
    preposition: 19,
    conjunction: 18,
    determiner: 17,
    article: 16,
    numeral: 15,
    interjection: 14,
    phrase: 13,
    idiom: 12,
    prefix: 8,
    suffix: 7,
    abbreviation: 5,
    acronym: 5,
    initialism: 4,
    symbol: 1,
    letter: 1,
    character: 1,
    'punctuation mark': 1,
    punctuation: 1,
};

function getPosRank(pos?: string): number {
    if (!pos) return 10;
    return POS_RANK_MAP[pos.toLowerCase().trim()] ?? 10;
}

function isNoiseDefinition(text: string): boolean {
    const clean = text.toLowerCase().trim();
    if (!clean) return true;
    if (clean === 'no definition text' || clean === 'sin texto de definición' || clean === 'sin texto de definicion')
        return true;
    if (/^\d+\s+no definition text/i.test(clean)) return true;
    if (/\biso\s*\d{3}(?:-\d+)?\b/i.test(clean)) return true;
    if (/\b(?:language|country|currency)\s+code\s+for\b/i.test(clean)) return true;
    if (/\bcódigo\s+de\s+(?:idioma|lengua|país|moneda)\b/i.test(clean)) return true;
    if (/\b(?:iata|icao)\s+(?:airport\s+)?code\b/i.test(clean)) return true;
    return false;
}

export class WiktionaryProvider implements OnlineDictionaryProvider {
    readonly name = 'Wiktionary';
    readonly supportedLanguages = Object.keys(WIKI_LANG_MAP);
    readonly timeout = 2500;

    private readonly _baseUrl = 'https://en.wiktionary.org/api/rest_v1/page/definition';

    async lookup(word: string, language: string, signal?: AbortSignal): Promise<DictionaryEntry[]> {
        if (!WIKI_LANG_MAP[language]) return [];

        try {
            // Use English Wiktionary which has entries for all languages
            const url = `${this._baseUrl}/${encodeURIComponent(word)}`;
            const response = await fetch(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: signal ?? AbortSignal.timeout(this.timeout),
            });

            if (!response.ok) return [];

            const data = await response.json();
            return this._mapResponse(data, word, language);
        } catch {
            return [];
        }
    }

    private _mapResponse(data: any, word: string, language: string): DictionaryEntry[] {
        // Wiktionary REST API returns { [langCode]: [{ partOfSpeech, language, definitions: [...] }] }
        const langKey = WIKI_LANG_MAP[language] || language;
        const sections = data[langKey];

        if (!Array.isArray(sections) || sections.length === 0) return [];

        // Sort sections by POS relevance: real linguistic parts of speech come first, Symbols/noise last
        const sortedSections = [...sections].sort((a, b) => {
            return getPosRank(b.partOfSpeech) - getPosRank(a.partOfSpeech);
        });

        const entries: DictionaryEntry[] = [];
        const linguisticData: { label: string; value: string | number; key: string }[] = [];

        // Collect language name from the first section
        const languageName = sortedSections[0]?.language;
        if (languageName && languageName !== language) {
            linguisticData.push({ label: 'Language', value: languageName, key: 'wiki_language' });
        }

        for (const section of sortedSections) {
            const pos = section.partOfSpeech || undefined;
            const definitions: DictionaryDefinition[] = [];

            if (!Array.isArray(section.definitions)) continue;

            for (const def of section.definitions) {
                // Definition text is HTML — strip tags & style content
                const meaning = this._stripHtml(def.definition || '');
                if (!meaning || meaning.trim().length === 0) continue;
                if (isNoiseDefinition(meaning)) continue;

                const examples: { sentence: string; collocations?: string[] }[] = [];
                if (Array.isArray(def.examples)) {
                    for (const ex of def.examples) {
                        const sentence = this._stripHtml(typeof ex === 'string' ? ex : ex.text || ex.example || '');
                        if (sentence) {
                            examples.push({ sentence });
                        }
                    }
                }
                // Also check parsedExamples
                if (Array.isArray(def.parsedExamples)) {
                    for (const ex of def.parsedExamples) {
                        const sentence = this._stripHtml(ex.example || '');
                        if (sentence) {
                            examples.push({ sentence });
                        }
                    }
                }

                definitions.push({
                    meaning,
                    partOfSpeech: pos,
                    examples: examples.length > 0 ? examples : undefined,
                });
            }

            if (definitions.length > 0) {
                // Add POS-specific data to linguisticData
                const sectionLinguistic = [...linguisticData];

                if (pos) {
                    sectionLinguistic.push({ label: 'Part of Speech', value: pos, key: `pos_${pos}` });
                }

                entries.push({
                    word,
                    language,
                    partOfSpeech: pos,
                    definitions,
                    linguisticData: sectionLinguistic.length > 0 ? sectionLinguistic : undefined,
                    source: 'api',
                });
            }
        }

        return entries;
    }

    /**
     * Strips HTML tags and style/script content from Wiktionary definition text.
     * Uses a regex approach safe for service worker context.
     */
    private _stripHtml(html: string): string {
        if (!html) return '';
        return html
            .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '') // Remove <style> and content completely
            .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '') // Remove <script> and content completely
            .replace(/<[^>]*>/g, '') // Remove HTML tags
            .replace(/\.mw-parser-output[^{}]*\{[^}]*\}/gi, '') // Remove stray CSS rules
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ') // Collapse whitespace
            .trim();
    }
}
