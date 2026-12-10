import { isBridgePageOrigin, isLocalCardChannelAllowed } from './trusted-origin';

// Word validators live in the shared contract (common/contracts), same code as the web app.
import { isValidAccountId, parseLanguage } from '@metheus/common/contracts';
export { parseLanguage, parseWord, parseWordRef, parseWordStatusUpdate } from '@metheus/common/contracts';

/**
 * Validation for the messages the Metheus web page sends to the extension through the bridge.
 *
 * The bridge content script shares its origin with every script of metheus.app, so it cannot tell
 * the app apart from an injected script. What it can do is keep the surface small: only the top
 * frame of a trusted tab, only well-formed payloads, and a cap on how fast the page can mutate state.
 */

const MAX_USER_ID_LENGTH = 128;
const MAX_COLLECTION_SIZE = 200_000;
const MAX_SHORT_STRING = 256;

export type BridgeSender = {
    id?: string;
    url?: string;
    origin?: string;
    frameId?: number;
    tab?: { id?: number };
};

/** True when the message comes from the top frame of a Metheus tab (where the bridge content script runs). */
export const isBridgeSender = (
    sender: BridgeSender | undefined,
    runtimeId?: string,
    allowLocal: boolean = isLocalCardChannelAllowed()
): boolean => {
    if (!sender || !sender.tab) return false;
    if (runtimeId !== undefined && sender.id !== runtimeId) return false;
    if (sender.frameId !== undefined && sender.frameId !== 0) return false;
    // The content script only runs on https metheus.app (plus local hosts in development builds).
    return isBridgePageOrigin(sender.url ?? sender.origin, allowLocal);
};

/**
 * The account a page says a message belongs to (`accountId`, optional in the contract). Absent is fine (older web: the
 * message is judged by the tab's handshake alone). Present but malformed is not: it can never match a handshake, so it
 * must not pass for "no claim".
 */
export const readClaimedAccount = (
    message: { accountId?: unknown } | undefined
): { ok: true; accountId?: string } | { ok: false } => {
    const value = message?.accountId;
    if (value === undefined) return { ok: true };
    return isValidAccountId(value) ? { ok: true, accountId: value } : { ok: false };
};

/** Legacy v0 auth message. Only the account id is read: any `apiKey` a v0 page still sends is ignored. */
export const parseAuthPush = (message: { userId?: unknown } | undefined) => {
    const userId = message?.userId;
    if (typeof userId !== 'string' || userId.length === 0 || userId.length > MAX_USER_ID_LENGTH) return undefined;
    return { userId };
};

const isCollection = (value: unknown) =>
    (Array.isArray(value) && value.length <= MAX_COLLECTION_SIZE) ||
    (typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.keys(value).length <= MAX_COLLECTION_SIZE);

const namedItems = (value: unknown): { id: string; name: string }[] | undefined => {
    if (!Array.isArray(value) || value.length > 5000) return undefined;
    const items: { id: string; name: string }[] = [];
    for (const item of value) {
        if (!item || typeof item.id !== 'string' || item.id.length > MAX_SHORT_STRING) continue;
        const name = typeof item.name === 'string' ? item.name.slice(0, MAX_SHORT_STRING) : item.id;
        items.push({ id: item.id, name });
    }
    return items;
};

/** Keeps only the fields (and shapes) the extension understands; anything else from the page is dropped. */
export const sanitizeBridgeConfig = (config: unknown) => {
    if (typeof config !== 'object' || config === null || Array.isArray(config)) return undefined;
    const input = config as Record<string, unknown>;
    const out: Record<string, unknown> = {};

    const decks = namedItems(input.decks);
    if (decks) out.decks = decks;
    const noteTypes = namedItems(input.noteTypes);
    if (noteTypes) out.noteTypes = noteTypes;

    for (const key of ['nativeLanguage', 'targetLanguage', 'interfaceLanguage'] as const) {
        const language = parseLanguage(input[key]);
        if (language) out[key] = language;
    }
    if (typeof input.miningDeckId === 'string' && input.miningDeckId.length <= MAX_SHORT_STRING) {
        out.miningDeckId = input.miningDeckId;
    }
    for (const key of ['knownWords', 'vocabularyCache', 'vocabulary'] as const) {
        if (isCollection(input[key])) out[key] = input[key];
    }
    return out;
};

/** Sliding-window limiter: allows `limit` events per `windowMs`. */
export const createRateLimiter = (limit: number, windowMs: number, now: () => number = Date.now) => {
    let events: number[] = [];
    return (): boolean => {
        const t = now();
        events = events.filter((time) => t - time < windowMs);
        if (events.length >= limit) return false;
        events.push(t);
        return true;
    };
};
