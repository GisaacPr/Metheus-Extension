import { isKnownWordStatus } from '@metheus/common/word-status';
import { useEffect, useMemo, useState } from 'react';
import { followStoredVocabularyCounts, type StoredVocabularyCounts } from '../../services/vocab-storage';

interface Deck {
    id: string;
    name: string;
}

/** What MetheusSyncService.getDecks() returns when the web never sent its decks. */
const DEFAULT_DECKS: Deck[] = [{ id: 'default', name: 'Default' }];
const DECKS_KEY = 'ln_cached_decks';

const decksOf = (value: unknown): Deck[] => (Array.isArray(value) ? (value as Deck[]) : DEFAULT_DECKS);

/**
 * Known words per language (keyed as `languages` spells them), words waiting in the backpack and the cached decks,
 * read from storage and kept current from the storage events. For the popup, the side panel and the settings page:
 * they used to load the whole word replica and read it again after every marked word.
 */
export const useStoredVocabulary = (languages: string[]) => {
    const [counts, setCounts] = useState<StoredVocabularyCounts>();
    const [decks, setDecks] = useState<Deck[]>([]);

    useEffect(() => followStoredVocabularyCounts(browser.storage, isKnownWordStatus, setCounts), []);

    useEffect(() => {
        let cancelled = false;
        browser.storage.local
            .get(DECKS_KEY)
            .then((stored) => {
                if (!cancelled) setDecks(decksOf(stored?.[DECKS_KEY]));
            })
            .catch((e) => console.warn('[Metheus] Could not read the cached decks', e));
        const listener = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
            if (areaName === 'local' && DECKS_KEY in changes) setDecks(decksOf(changes[DECKS_KEY].newValue));
        };
        browser.storage.onChanged.addListener(listener);
        return () => {
            cancelled = true;
            browser.storage.onChanged.removeListener(listener);
        };
    }, []);

    const knownWordCounts = useMemo(() => {
        const result: Record<string, number> = {};
        for (const language of languages) result[language] = counts?.byLanguage[language.toLowerCase()] ?? 0;
        return result;
    }, [counts, languages]);

    return { knownWordCounts, pendingWords: counts?.pending ?? 0, decks };
};
