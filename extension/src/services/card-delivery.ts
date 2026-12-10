import type { SettingsProvider } from '@metheus/common/settings';
import { CardCreatedUpdate, parseCardCreatedAck } from '@metheus/common/contracts';
import { CardOutbox, ExportNotice, OutboxCounts, OutboxEntry } from './card-outbox';
import { isLocalCardChannelAllowed, metheusTabUrlPatterns, resolveMetheusUrl } from './trusted-origin';

/**
 * The tab this worker opened last, while it may still be loading. tabs.query matches tab.url, and a tab just created
 * has only a pendingUrl until its navigation commits: without this, a card mined a moment later (or at the same
 * time) found "no Metheus tab" and opened another one.
 */
let openedTabId: number | undefined;
let opening: Promise<void> | undefined;

const openedTabStillLoading = async (): Promise<boolean> => {
    if (openedTabId === undefined) return false;
    try {
        const tab = await browser.tabs.get(openedTabId);
        if (tab?.status === 'loading') return true;
    } catch {
        // Closed.
    }
    openedTabId = undefined;
    return false;
};

const ensureMetheusWebTab = (settings: SettingsProvider): Promise<void> =>
    (opening ??= (async () => {
        try {
            const allowLocal = isLocalCardChannelAllowed();
            const tabs = await browser.tabs.query({ url: metheusTabUrlPatterns(allowLocal) });
            if (tabs.length > 0 || (await openedTabStillLoading())) {
                return;
            }

            const baseOrigin = resolveMetheusUrl(await settings.getSingle('metheusUrl'), allowLocal);

            let tab: { id?: number } | undefined;
            try {
                tab = await browser.tabs.create({ url: `${baseOrigin}/browser`, active: false });
            } catch {
                tab = await browser.tabs.create({ url: baseOrigin, active: false });
            }
            openedTabId = tab?.id;
        } finally {
            opening = undefined;
        }
    })());

interface CardDeliveryDeps {
    settings: SettingsProvider;
    outbox: CardOutbox;
    /** Sends a `METHEUS_BACKPACK_UPDATED` payload to every open Metheus tab. */
    broadcast: (data: CardCreatedUpdate) => Promise<void>;
}

let defaultOutbox: CardOutbox | undefined;
export const getCardOutbox = (): CardOutbox => (defaultOutbox ??= new CardOutbox());

const currentAccountId = async (settings: SettingsProvider): Promise<string | undefined> => {
    const value = await settings.getSingle('metheusUserId');
    return typeof value === 'string' && value.length > 0 ? value : undefined;
};

let migration: Promise<unknown> | undefined;

/** Moves the old storage.local queue into the outbox, once per service worker start. Safe to call many times. */
export const ensureOutboxMigrated = (deps: Pick<CardDeliveryDeps, 'settings' | 'outbox'>): Promise<unknown> => {
    migration ??= (async () => {
        try {
            const accountId = await currentAccountId(deps.settings);
            const result = await deps.outbox.migrateLegacyQueue(browser.storage.local, accountId);
            if (result.migrated > 0) {
                console.log('[CardOutbox] Migrated pending cards from the old queue', result);
            }
        } catch (e) {
            // Retry on the next start; the old queue is untouched when this fails.
            migration = undefined;
            console.warn('[CardOutbox] Legacy queue migration failed', e);
        }
    })();
    return migration;
};

/** Test hook. */
export const resetOutboxMigrationForTests = () => {
    migration = undefined;
};

let flushing: Promise<number> | undefined;
/** A flush asked for while one runs: the widest of them (see `FlushOptions`), run right after it. */
let queuedWindow: number | undefined;

/**
 * How long a card offered to the web counts as in flight: the web ACKs a card it stored within moments, so until then
 * a request for the backpack (the web asks on every focus) does not send it again.
 */
export const OFFERED_CARD_IN_FLIGHT_MS = 60_000;

export interface FlushOptions {
    /**
     * Leaves out the cards offered less than this long ago (Infinity: every card offered before). Omitted: every
     * pending card, as when a page (re)connects: it may have missed everything sent before its handshake.
     */
    skipOfferedWithinMs?: number;
}

/**
 * Offers the pending cards of the current account to the open Metheus tabs. Called on mining (only the cards never
 * offered: the ones before it were offered when mined or when the page connected), when a Metheus page loads, answers
 * the handshake or asks for data, and when the browser starts. Cards stay pending until the web ACKs.
 */
export const flushOutbox = (deps: CardDeliveryDeps, options: FlushOptions = {}): Promise<number> => {
    const window = options.skipOfferedWithinMs ?? 0;
    if (flushing) {
        queuedWindow = Math.min(queuedWindow ?? Infinity, window);
        return flushing;
    }
    flushing = (async () => {
        let sent = 0;
        try {
            let current: number | undefined = window;
            while (current !== undefined) {
                queuedWindow = undefined;
                await ensureOutboxMigrated(deps);
                const accountId = await currentAccountId(deps.settings);
                // Cards mined before any account was known go to the first account that is offered them, for good.
                if (accountId) await deps.outbox.claimUnstamped(accountId);
                const pending = await deps.outbox.listPending(
                    accountId,
                    current > 0 ? { skipOfferedSince: Date.now() - current } : {}
                );
                if (pending.length > 0) {
                    await deps.outbox.markAttempted(pending.map((entry) => entry.cardUid));
                }
                for (const entry of pending) {
                    try {
                        await deps.broadcast(entry.data);
                        sent++;
                    } catch (e) {
                        console.warn('[CardOutbox] Delivery attempt failed, the card stays pending', e);
                    }
                }
                current = queuedWindow;
            }
        } finally {
            flushing = undefined;
            queuedWindow = undefined;
        }
        return sent;
    })();
    return flushing;
};

interface SubmitCardInput {
    requestId: string;
    card: CardCreatedUpdate['card'];
    senderTabId?: number;
    exportNotice?: ExportNotice;
}

/**
 * A card was mined: assign its identity (cardUid), store it in the outbox FIRST, then try to deliver it and open
 * a Metheus tab if none is open. Throws when the card could not be stored (the caller must show the error:
 * the card is not safe).
 */
export const submitMinedCard = async (deps: CardDeliveryDeps, input: SubmitCardInput): Promise<OutboxEntry> =>
    (await submitAndReport(deps, input)).entry;

const submitAndReport = async (
    deps: CardDeliveryDeps,
    input: SubmitCardInput
): Promise<{ entry: OutboxEntry; created: boolean }> => {
    await ensureOutboxMigrated(deps);
    const accountId = await currentAccountId(deps.settings);
    const result = await deps.outbox.enqueueOnce({ ...input, accountId });
    // Only what was never offered (this card): resending every pending card, media included, on every mined card
    // cost each mining a read and a rewrite of all of them while the web was not there to confirm.
    await flushOutbox(deps, { skipOfferedWithinMs: Infinity });
    try {
        await ensureMetheusWebTab(deps.settings);
    } catch (e) {
        console.warn('[CardOutbox] Could not open a Metheus tab; the card stays pending', e);
    }
    return result;
};

interface SubmitOnceResult {
    entry: OutboxEntry;
    /** The request had been submitted before (the outbox keeps the first one): nothing new was recorded. */
    duplicate: boolean;
}

/**
 * `submitMinedCard` for callers that also count the mining (daily counter, history) and can see the same request twice:
 * the popup resends a card with the same `requestId` when it got no ACK within 12-22 s. The outbox already refuses a
 * second entry, but the counters sit outside it and counted the card twice. `onNew` runs only for the first submission
 * of a `requestId`.
 */
export const submitMinedCardOnce = async (
    deps: CardDeliveryDeps,
    input: SubmitCardInput,
    onNew: (entry: OutboxEntry) => Promise<void>
): Promise<SubmitOnceResult> => {
    // "Is it new?" is decided by the same transaction that stores it: two simultaneous submissions of one request
    // (popup media capture and its fallback) used to both read "absent" first and both count the card.
    const { entry, created } = await submitAndReport(deps, input);

    if (!created) {
        return { entry, duplicate: true };
    }

    await onNew(entry);
    return { entry, duplicate: false };
};

interface AckOutcome {
    firstTime: boolean;
    entry?: OutboxEntry;
    cardId: string;
    requestId?: string;
    /** The ACK came from a page that is not signed in with the card's account: nothing was changed. */
    rejected?: 'account-mismatch';
}

/**
 * Processes the web's confirmation. Returns undefined when the message is not a valid ACK.
 *
 * `from` is the account of the page that sent it (its handshake): a pending card stamped with an account is only
 * confirmed by a page signed in with that account, because that is the database the card was written to. A refused
 * ACK leaves the card pending; it is offered again to the right page. Omit `from` to skip the check.
 */
export const acknowledgeCard = async (
    outbox: CardOutbox,
    message: unknown,
    from?: { accountId?: string }
): Promise<AckOutcome | undefined> => {
    const ack = parseCardCreatedAck(message);
    if (!ack) {
        return undefined;
    }
    if (from) {
        const entry =
            (ack.cardUid ? await outbox.get(ack.cardUid) : undefined) ??
            (ack.requestId ? await outbox.findByRequestId(ack.requestId) : undefined);
        if (entry && entry.status === 'pending' && entry.accountId && entry.accountId !== from.accountId) {
            return { firstTime: false, cardId: ack.cardId, requestId: ack.requestId, rejected: 'account-mismatch' };
        }
    }
    const result = await outbox.acknowledge({ cardUid: ack.cardUid, requestId: ack.requestId, cardId: ack.cardId });
    return {
        firstTime: result.firstTime,
        entry: result.entry,
        cardId: ack.cardId,
        requestId: ack.requestId ?? result.entry?.requestId,
    };
};

export const getOutboxStatus = async (deps: Pick<CardDeliveryDeps, 'settings' | 'outbox'>): Promise<OutboxCounts> => {
    await ensureOutboxMigrated(deps);
    return deps.outbox.counts(await currentAccountId(deps.settings));
};
