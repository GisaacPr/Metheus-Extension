import type { UnifiedEntry } from '../ui/dictionary-adapter';

type Definition = UnifiedEntry['definitions'][number];

/**
 * Sense in context: the popup paints the local order at once and asks the web (POST https://metheus.app/api/dictionary/sense:
 * Gemini Decision 1 picks the sense; if none fits, a Flash model writes the missing one) which sense this line uses.
 * The background makes the call (host permission for metheus.app); on any failure the local order stays.
 * Same option text and same answer handling as the web (Metheus/src/lib/dictionary/context-sense.ts).
 */

export const MAX_CONTEXT_SENSES = 40;

export type ContextSense = { meaning: string } | { added: Definition };
/** What the background hands back to the popup: the raw answer of the web route, or null. */
export type ContextSenseAnswer = { index?: number; sense?: unknown; none?: boolean } | null;

export function senseOption(def: Definition, nativeCode: string): string {
    const tr = def.translations?.[nativeCode];
    return `${def.partOfSpeech ? `(${def.partOfSpeech}) ` : ''}${def.meaning}${tr ? ` [${tr}]` : ''}`.slice(0, 300);
}

/** The route's answer, as the popup paints it. */
export function readContextSense(j: any, defs: Definition[]): ContextSense | null {
    if (Number.isInteger(j?.index)) {
        const meaning = defs[j.index]?.meaning;
        return meaning ? { meaning } : null;
    }
    const s = j?.sense;
    if (s && typeof s.meaning === 'string' && s.meaning) {
        return {
            added: {
                index: 0,
                meaning: s.meaning,
                partOfSpeech: typeof s.partOfSpeech === 'string' ? s.partOfSpeech : undefined,
                translations: s.translations && typeof s.translations === 'object' ? s.translations : undefined,
                synonyms: [],
                antonyms: [],
                examples: [],
            },
        };
    }
    return null;
}

/** Puts the picked (or generated) sense first; the rest keep their order. */
export function applyContextSense<T extends { meaning: string }>(definitions: T[], picked: ContextSense | null): T[] {
    if (!picked) return definitions;
    if ('added' in picked) {
        return [picked.added as unknown as T, ...definitions.filter((d) => d.meaning !== picked.added.meaning)];
    }
    const at = definitions.findIndex((d) => d.meaning === picked.meaning);
    if (at <= 0) return definitions;
    return [definitions[at], ...definitions.slice(0, at), ...definitions.slice(at + 1)];
}

export type ContextSenseRequest = { lang: string; word: string; line: string; senses: string[] };

/** Background: asks the web route. A generated sense can take a few seconds. */
export async function requestContextSense(base: string, req: ContextSenseRequest): Promise<ContextSenseAnswer> {
    if (req.senses.length < 1 || !req.line.trim() || !req.word.trim()) return null;
    try {
        const r = await fetch(`${base.replace(/\/$/, '')}/api/dictionary/sense`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                lang: req.lang,
                word: req.word.slice(0, 80),
                line: req.line.trim().slice(0, 400),
                senses: req.senses.slice(0, MAX_CONTEXT_SENSES).map((s) => s.slice(0, 300)),
            }),
            signal: AbortSignal.timeout(50_000),
        });
        if (!r.ok) return null;
        return await r.json();
    } catch {
        return null;
    }
}
