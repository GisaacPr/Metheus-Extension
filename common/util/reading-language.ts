/** Idiomas con lecturas sobre el subtítulo: furigana (ja), pinyin (zh), romanización (ko) y acento tónico (ru). */
export const READING_LANGUAGES = ['ja', 'zh', 'ko', 'ru'] as const;
export type ReadingLanguage = (typeof READING_LANGUAGES)[number];

/** El idioma base si tiene lecturas ('zh-TW' -> 'zh'), o null. */
export function readingLanguage(language: string | undefined | null): ReadingLanguage | null {
    const base = String(language ?? '')
        .toLowerCase()
        .split(/[-_]/)[0];
    return (READING_LANGUAGES as readonly string[]).includes(base) ? (base as ReadingLanguage) : null;
}
