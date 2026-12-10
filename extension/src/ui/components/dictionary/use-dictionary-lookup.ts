/**
 * Lookup state machine of the dictionary popup: local result + progressive online enrichment.
 *
 * Kept out of the .tsx component so it can be tested with the real React effect (jest only transforms .ts).
 * Invariants (see the tests):
 *  - Every asynchronous result (local lookup, online batch, cache write) is tied to the word/lookup that started it;
 *    a result that arrives after the user moved to another word is dropped, never merged into the new entry.
 *  - Online enrichment is keyed by word (a phrase-detection re-run does not restart or duplicate it).
 *  - The lookup cache only stores an entry after the local lookup of that very cache key resolved, with the status
 *    that lookup returned.
 */
import { useEffect, useRef, useState } from 'react';
import type { UnifiedEntry } from '../../dictionary-adapter';
import { mergeEntryBatch, sanitizeEntryDefinitions } from './entry-merge';

// LRU cache for instant re-visit of the same word in the same sentence
const _lookupCache = new Map<string, { entry: UnifiedEntry | null; status: number; timestamp: number }>();
const _CACHE_TTL = 120_000;
const _CACHE_MAX = 50;
export const makeLookupCacheKey = (word: string, sentence?: string, language?: string, longestMatch?: string) =>
    [word, sentence || '', language || '', longestMatch || ''].join('::');

export const clearDictionaryLookupCache = () => _lookupCache.clear();

const writeLookupCache = (key: string, entry: UnifiedEntry | null, status: number) => {
    if (_lookupCache.size >= _CACHE_MAX && !_lookupCache.has(key)) {
        const oldestKey = _lookupCache.keys().next().value;
        if (oldestKey) _lookupCache.delete(oldestKey);
    }
    _lookupCache.set(key, { entry, status, timestamp: Date.now() });
};

export interface UseDictionaryLookupOptions {
    word: string;
    context?: string;
    contextLanguage?: string;
    longestMatch?: string;
    isOpen: boolean;
    onGetDefinition: (word: string) => Promise<UnifiedEntry | null>;
    onGetWordStatus: (word: string) => Promise<number>;
    onOnlineEnrich?: (word: string, language: string, onBatch: (batch: UnifiedEntry) => void) => Promise<void>;
    /** Called when the popup starts showing a lookup (reset local UI state such as the learning-level picker). */
    onLookupReset?: () => void;
}

export function useDictionaryLookup({
    word,
    context,
    contextLanguage,
    longestMatch,
    isOpen,
    onGetDefinition,
    onGetWordStatus,
    onOnlineEnrich,
    onLookupReset,
}: UseDictionaryLookupOptions) {
    const [entry, setEntryState] = useState<UnifiedEntry | null>(null);
    const [requestedWord, setRequestedWord] = useState<string>(word);
    const [loading, setLoading] = useState(false);
    const [status, setStatusState] = useState<number>(0);
    const [isEnriching, setIsEnriching] = useState(false);

    // Track word changes separately to avoid resetting entry/loading when
    // the effect re-runs due to callback changes (e.g. longestMatch arrival).
    const prevLookupWordRef = useRef<string | null>(null);
    const resolvedLookupKeyRef = useRef<string | null>(null);
    const lookupRequestRef = useRef(0);
    const popupWasOpenRef = useRef(false);
    const onlineKeyRef = useRef<string | null>(null);
    // Bumped every time the visible word changes (or the popup closes): invalidates every pending online batch.
    const wordGenerationRef = useRef(0);
    // Mirror of the visible entry/status so merges and cache writes never run inside a state updater.
    const entryRef = useRef<UnifiedEntry | null>(null);
    const statusRef = useRef(0);
    // Cache key of the latest lookup, and the key whose local result already resolved.
    const activeCacheKeyRef = useRef<string | null>(null);
    const localResolvedKeyRef = useRef<string | null>(null);
    // True once the local dictionary produced the visible entry: its part of speech stays the primary one.
    const localAnchoredRef = useRef(false);
    const onLookupResetRef = useRef(onLookupReset);
    onLookupResetRef.current = onLookupReset;

    const setEntry = (next: UnifiedEntry | null) => {
        entryRef.current = next;
        setEntryState(next);
    };
    const setStatus = (next: number) => {
        statusRef.current = next;
        setStatusState(next);
        // El cache guarda el status: sin esto, reabrir la palabra dentro del TTL mostraria el anterior.
        const cachedLookup = activeCacheKeyRef.current ? _lookupCache.get(activeCacheKeyRef.current) : undefined;
        if (cachedLookup) cachedLookup.status = next;
    };

    useEffect(() => {
        const wasOpen = popupWasOpenRef.current;
        popupWasOpenRef.current = isOpen;
        if (!isOpen || !word) {
            // Closed: pending online batches are dropped and the next open of the same word may enrich again.
            onlineKeyRef.current = null;
            wordGenerationRef.current += 1;
            return;
        }

        const isNewWord = prevLookupWordRef.current !== word;
        const cacheKey = makeLookupCacheKey(word, context, contextLanguage, longestMatch);
        const isNewLookup = resolvedLookupKeyRef.current !== cacheKey;
        const isSameActiveLookup = !isNewLookup && wasOpen;

        // Callback identity can change when phrase detection updates the wrapper.
        // Do not relaunch an identical lookup, but do allow a new longestMatch key
        // to resolve against the already visible base entry.
        if (isSameActiveLookup) {
            setLoading(false);
            return;
        }

        if (isNewWord) {
            // Whatever was still in flight for the previous word must never touch this one.
            wordGenerationRef.current += 1;
            onlineKeyRef.current = null;
            localAnchoredRef.current = false;
        }

        resolvedLookupKeyRef.current = cacheKey;
        activeCacheKeyRef.current = cacheKey;
        const requestId = ++lookupRequestRef.current;
        let cancelled = false;
        const cached = _lookupCache.get(cacheKey);

        if (cached && Date.now() - cached.timestamp < _CACHE_TTL) {
            if (isNewWord || isNewLookup) {
                prevLookupWordRef.current = word;
                setRequestedWord(word);
                setEntry(cached.entry);
                setStatus(cached.status);
                setIsEnriching(false);
                localResolvedKeyRef.current = cacheKey;
                localAnchoredRef.current = !!cached.entry;
            }
            setLoading(false);
            onLookupResetRef.current?.();
            return () => {
                cancelled = true;
            };
        }

        localResolvedKeyRef.current = null;
        if (isNewWord) {
            prevLookupWordRef.current = word;
            setRequestedWord(word);
            setLoading(true);
            setEntry(null);
            setIsEnriching(false);
            onLookupResetRef.current?.();
        }

        // Online enrichment is independent of the local lookup: it starts as soon as the language is known
        // (immediately when the caller supplied it) and every provider batch merges into whatever is on screen.
        // It is keyed by word, not by this effect run, so a phrase-detection re-run does not drop or repeat it.
        const launchOnlineEnrichment = (language: string) => {
            if (!onOnlineEnrich) return;
            const onlineKey = `${word}::${language}`;
            if (onlineKeyRef.current === onlineKey) return;
            onlineKeyRef.current = onlineKey;
            const generation = wordGenerationRef.current;
            const isCurrent = () => onlineKeyRef.current === onlineKey && wordGenerationRef.current === generation;
            setIsEnriching(true);

            const mergeOnlineBatch = (batch: UnifiedEntry) => {
                if (!isCurrent()) return;
                const prev = entryRef.current;
                const merged = mergeEntryBatch(prev, batch, { keepPrimaryPos: localAnchoredRef.current });
                if (merged && merged !== prev) {
                    setEntry(merged);
                    // Only cache once the local lookup of the latest cache key resolved, and with its status.
                    const key = activeCacheKeyRef.current;
                    if (key && localResolvedKeyRef.current === key) {
                        writeLookupCache(key, merged, statusRef.current);
                    }
                }
                setLoading(false);
            };

            onOnlineEnrich(word, language, mergeOnlineBatch)
                .catch(() => {})
                .finally(() => {
                    if (isCurrent()) setIsEnriching(false);
                });
        };

        if (contextLanguage) {
            launchOnlineEnrichment(contextLanguage);
        }

        // Parallel fetch: definition + status
        Promise.all([onGetDefinition(word), onGetWordStatus(word)])
            .then(([fetchedEntry, fetchedStatus]) => {
                if (cancelled || requestId !== lookupRequestRef.current) {
                    return;
                }
                const sanitized = sanitizeEntryDefinitions(fetchedEntry);

                setStatus(fetchedStatus || 0);

                // The local result is primary; anything online that already arrived is kept (not overwritten).
                // A failed phrase re-lookup never replaces a good entry with null.
                const prev = entryRef.current;
                const merged = sanitized
                    ? prev
                        ? mergeEntryBatch(sanitized, prev, { keepPrimaryPos: true })
                        : sanitized
                    : prev;
                if (sanitized) localAnchoredRef.current = true;
                setEntry(merged);
                localResolvedKeyRef.current = cacheKey;
                if (merged) writeLookupCache(cacheKey, merged, statusRef.current);

                // Languages unknown up front (e.g. plain pages): use the language of the entry we found.
                launchOnlineEnrichment(fetchedEntry?.language || contextLanguage || 'en');
            })
            .catch((err) => {
                if (!cancelled && requestId === lookupRequestRef.current) {
                    console.error('Popup Error:', err);
                }
            })
            .finally(() => {
                if (!cancelled && requestId === lookupRequestRef.current) {
                    setLoading(false);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [word, context, contextLanguage, longestMatch, isOpen, onGetDefinition, onGetWordStatus, onOnlineEnrich]);

    return { entry, status, setStatus, loading, isEnriching, requestedWord };
}
