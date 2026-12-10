import { buildWordKey, wordEntryKey, type WordEntry } from '@metheus/common/contracts';
import type { KnownWord, WordStatus } from './metheus-sync';
import { accentFoldedKey } from './accent-keys';

/**
 * How the web's snapshot / deltas land in the extension's word cache (A04 stage 4). Pure functions over the
 * cache and the backpack (`pending`: words changed in the extension that the web has not absorbed yet).
 *
 * A word waiting in the backpack (changed here, not yet absorbed by the web) is never overwritten by the web's
 * data and is kept even if the snapshot does not list it: it leaves the backpack only through the web's CLEAR,
 * and the web then sends the merged result back as a change. No clock comparison between machines is needed;
 * `rev` (this extension's own counter) only protects the GET -> CLEAR window.
 */

/** Cache statuses are 0-5: 99 (ignored) counts as known, so it is shown like a known word. */
const cacheStatusFor = (status: number): WordStatus =>
    status >= 99 ? 5 : (Math.max(0, Math.min(5, Math.floor(status))) as WordStatus);

const toKnownWord = (entry: WordEntry): KnownWord => ({
    word: entry.word,
    language: entry.language,
    status: cacheStatusFor(entry.status),
    lastSeen: entry.rev,
    encounters: 1,
    rev: entry.rev,
});

/** Applies one entry (status 0 removes). Returns true when the web's value was taken. */
const applyEntry = (cache: Map<string, KnownWord>, pending: Map<string, KnownWord>, entry: WordEntry): boolean => {
    const key = wordEntryKey(entry);
    if (pending.has(key)) {
        return false; // changed in the extension and not absorbed yet: it travels to the web first
    }
    if (entry.status === 0) {
        cache.delete(key);
    } else {
        const previous = cache.get(key);
        cache.set(key, { ...toKnownWord(entry), encounters: previous?.encounters ?? 1 });
    }
    return true;
};

export const applyWordsSnapshot = (
    cache: Map<string, KnownWord>,
    pending: Map<string, KnownWord>,
    words: WordEntry[]
): { applied: number; keptLocal: number } => {
    const previous = new Map(cache);
    cache.clear();
    let applied = 0;
    const seen = new Set<string>();
    for (const entry of words) {
        seen.add(wordEntryKey(entry));
        if (applyEntry(cache, pending, entry)) applied++;
        else {
            const key = wordEntryKey(entry);
            const local = pending.get(key);
            if (local) cache.set(buildWordKey(local.language, local.word), local);
        }
    }
    // Words the snapshot does not list are gone, unless they are waiting in the backpack (newer than the web).
    let keptLocal = 0;
    for (const [key, word] of previous) {
        if (seen.has(key)) continue;
        if (pending.has(key)) {
            cache.set(key, pending.get(key) ?? word);
            keptLocal++;
        }
    }
    return { applied, keptLocal };
};

/**
 * `removed`: keys dropped because the web's change supersedes them. An English word with accents from the web
 * ("en:café") replaces this side's same word without them ("en:cafe", see `accent-keys.ts`) unless that one is
 * waiting in the backpack: the web absorbs an incoming "cafe" into its "café", so a "cafe" left here would keep the
 * old status and win every lookup of the subtitle's "cafe".
 */
export const applyWordsDelta = (
    cache: Map<string, KnownWord>,
    pending: Map<string, KnownWord>,
    changes: WordEntry[]
): { applied: number; removed: string[] } => {
    let applied = 0;
    const removed: string[] = [];
    for (const change of changes) {
        if (!applyEntry(cache, pending, change)) continue;
        applied++;
        const folded = change.status === 0 ? null : accentFoldedKey(wordEntryKey(change));
        if (folded && cache.has(folded) && !pending.has(folded)) {
            cache.delete(folded);
            removed.push(folded);
        }
    }
    return { applied, removed };
};
