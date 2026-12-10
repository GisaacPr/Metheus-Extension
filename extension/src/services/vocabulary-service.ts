import { MetheusDictionaryService } from './metheus-dictionary';
import { rankSensesByCues } from './sense-cues';
import { UnifiedEntry } from '../ui/dictionary-adapter';

export class VocabularyService {
    /**
     * Performs a "Sliding Window Greedy Lookup" to find the longest matching dictionary entry
     * that INCLUDES the word at the clicked position.
     *
     * Strategy:
     * 1. Iterate phrase lengths from MAX (4) down to 1.
     * 2. For each length, check all possible start positions such that the phrase covers textTokenized[clickedIndex].
     * 3. Clean the candidate phrase and check the DB.
     * 4. Return the first (longest) match found.
     *
     * @param textTokenized Array of string tokens (words and punctuation)
     * @param clickedIndex Index of the clicked token in textTokenized
     * @param dictionaryService Instance of dictionary service for lookup
     * @param language Dictionary language
     * @returns The longest matching phrase string, or null if no match found.
     */
    static async findLongestMatch(
        textTokenized: string[],
        clickedIndex: number,
        dictionaryService: MetheusDictionaryService,
        language: string
    ): Promise<string | null> {
        const MAX_PHRASE_LENGTH = 4; // Idioms rarely exceed 4 words ("get out of hand")

        // Ensure bounds
        if (clickedIndex < 0 || clickedIndex >= textTokenized.length) return null;

        // The window is measured in WORDS, not tokens: the tokenizer also emits spaces and punctuation as tokens,
        // so counting tokens made "get out of hand" (7 tokens) impossible to find.
        const isWordToken = (token: string) => /[\p{L}\p{N}\p{M}]/u.test(token);
        const wordIndices: number[] = [];
        let clickedWordPos = -1;
        textTokenized.forEach((token, index) => {
            if (isWordToken(token)) {
                if (index === clickedIndex) clickedWordPos = wordIndices.length;
                wordIndices.push(index);
            }
        });
        if (clickedWordPos === -1) return null;

        // SLIDING WINDOW STRATEGY:
        // We want to find the longest phrase (4 words -> 1) that:
        // 1. EXISTS in the dictionary
        // 2. INCLUDES the clicked word
        // Every window of every length is checked in ONE parallel round (it used to be up to four
        // sequential rounds, each waiting for the previous one). The longest matching phrase still wins.
        const candidates: { phrase: string; length: number }[] = [];
        for (let length = MAX_PHRASE_LENGTH; length >= 1; length--) {
            const minStart = Math.max(0, clickedWordPos - length + 1);
            for (let start = minStart; start <= clickedWordPos; start++) {
                const lastWord = start + length - 1;
                if (lastWord >= wordIndices.length) continue;
                const from = wordIndices[start];
                const to = wordIndices[lastWord] + 1;
                const slice = textTokenized.slice(from, to);

                // A phrase never spans a sentence boundary ("I get out. Of course" is not "get out of").
                if (length > 1 && slice.slice(1, -1).some((t) => !isWordToken(t) && /[.!?;。！？]/.test(t))) continue;

                // Clean for dictionary lookup (trim edges, remove trailing punctuation)
                // e.g. "figure out." -> "figure out"
                // IMPORTANT: Use replace logic that preserves CJK but removes punctuation
                const cleanPhrase = slice
                    .join('')
                    .trim()
                    .replace(/[.,;!?"\(\)]+$/, '')
                    .toLowerCase();

                if (cleanPhrase && !candidates.some((c) => c.phrase === cleanPhrase)) {
                    candidates.push({ phrase: cleanPhrase, length });
                }
            }
        }

        const results = await Promise.all(
            candidates.map(async ({ phrase }) => {
                const result = await dictionaryService.lookup(phrase, language, undefined, {
                    skipBlockingOnline: true,
                });
                return { phrase, found: result.found };
            })
        );

        // candidates are ordered longest length first
        const match = results.find((result) => result.found);
        if (match) {
            return match.phrase;
        }

        return null;
    }

    /**
     * Reorders dictionary definitions based on semantic overlap with the surrounding context.
     * Uses a "Keyword Overlap" heuristic.
     */
    static rankDefinitions(
        definitions: UnifiedEntry['definitions'],
        contextTokens: string[]
    ): UnifiedEntry['definitions'] {
        if (!contextTokens || contextTokens.length === 0 || !definitions || definitions.length <= 1) {
            return definitions;
        }

        // Cue words of each sense, as on the web (VocabularyService.rankDefinitions). Counting sentence words found
        // in the definition was measured worse than keeping the dictionary order.
        return rankSensesByCues(definitions, contextTokens);
    }
}
