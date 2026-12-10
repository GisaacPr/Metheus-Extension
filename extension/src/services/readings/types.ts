/**
 * Lecturas sobre el subtítulo: furigana (ja), pinyin (zh), romanización (ko) y acento tónico (ru).
 * Se calculan en el background (`readings-service.ts`); el content script las pide por línea (`readings-client.ts`)
 * y el colorizer las dibuja dentro de cada palabra. No cambian los tokens ni las palabras conocidas.
 */

/** Un tramo de la palabra: [texto, lectura encima]. Sin lectura se dibuja tal cual (en ruso, la palabra con tilde). */
export type RubySeg = [base: string, reading?: string];

/** Lo que el content script manda por línea: los tokens del colorizer (texto y si es palabra). */
export interface ReadingToken {
    t: string;
    w: boolean;
}

/** Por token de la línea: sus tramos, o null si no lleva lectura. */
export type LineReadings = (RubySeg[] | null)[];

export type ReadingsMode = 'unknown' | 'all';

// Compartido con los ajustes (common): la pagina de ajustes tambien muestra el control de lecturas.
export { readingLanguage, type ReadingLanguage } from '@metheus/common/util/reading-language';
