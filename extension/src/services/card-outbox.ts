import Dexie, { Table } from 'dexie';
import { CardCreatedUpdate, isValidCardUid } from '@metheus/common/contracts';

/**
 * Outbox of mined cards (A04, stage 3).
 *
 * - Lives in its own IndexedDB (not storage.local: no 10 MB quota, media stays out of the settings store).
 * - Every card has a `cardUid` generated when it is mined. It identifies the card forever, so the same
 *   card delivered five times is created once on the web side.
 * - Entries do not expire. A card leaves "pending" ONLY when the web confirmed it with an ACK
 *   { cardUid | requestId, cardId }. Confirmed entries are kept (without their media) as a short-lived record
 *   so a late/repeated ACK or replay is recognised, and are purged by age, never while pending.
 * - Every entry belongs to an account. An account switch never mixes cards: cards stamped with another
 *   account stay stored and are not offered to the current one.
 */

export type OutboxStatus = 'pending' | 'delivered';

export interface ExportNotice {
    tabId: number;
    src?: string;
    /** The video-side `card-exported` message to emit once the web confirmed the card (no media inside). */
    message: Record<string, unknown>;
}

export interface OutboxEntry {
    cardUid: string;
    requestId: string;
    accountId?: string;
    data: CardCreatedUpdate;
    senderTabId?: number;
    createdAt: number;
    attempts: number;
    lastAttemptAt?: number;
    status: OutboxStatus;
    deliveredAt?: number;
    cardId?: string;
    deckId?: string;
    exportNotice?: ExportNotice;
    /** Set when the entry came from the old storage.local queue. */
    migrated?: boolean;
}

interface EnqueueInput {
    cardUid?: string;
    requestId: string;
    accountId?: string;
    card: CardCreatedUpdate['card'];
    senderTabId?: number;
    exportNotice?: ExportNotice;
}

export interface OutboxCounts {
    /** Waiting for the web, for the current account. */
    pending: number;
    /** Waiting, but they belong to another account (kept, not delivered here). */
    otherAccounts: number;
}

interface AckResult {
    entry?: OutboxEntry;
    /** True only the first time the ACK for this card is processed. */
    firstTime: boolean;
}

const OUTBOX_DB_NAME = 'MetheusCardOutbox';
const DELIVERED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** After the ACK the media is kept this long, in case the ACK was forged or the web lost the card. */
const PAYLOAD_GRACE_MS = 24 * 60 * 60 * 1000;
export const LEGACY_QUEUE_STORAGE_KEY = 'metheusPendingCardCreates';

const newCardUid = (): string => crypto.randomUUID();

/** Stable uid for a card that only had a requestId (old storage.local queue): migrating twice yields the same entry. */
const utf8Bytes = (value: string): Uint8Array => {
    const binary = encodeURIComponent(value).replace(/%([0-9A-F]{2})/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16))
    );
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

export const legacyCardUid = async (requestId: string): Promise<string> => {
    // Hash instead of slicing: any requestId (length, characters) gives a valid, collision-free uid.
    const digest = await crypto.subtle.digest('SHA-256', utf8Bytes(requestId));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    return `legacy:${hex.slice(0, 32)}`;
};

class OutboxDatabase extends Dexie {
    entries!: Table<OutboxEntry, string>;

    constructor(name: string) {
        super(name);
        this.version(1).stores({
            entries: 'cardUid, requestId, status, createdAt',
        });
        // Pending cards per account, and when each was last offered, straight from the indexes: counting the pending
        // cards (the popup asks every 3 s) or picking the ones to offer used to load every pending card with its media.
        this.version(2).stores({
            entries: 'cardUid, requestId, status, createdAt, [status+accountId], lastAttemptAt',
        });
    }
}

const belongsTo = (entry: OutboxEntry, accountId: string | undefined) =>
    entry.accountId === undefined || entry.accountId === accountId;

export class CardOutbox {
    private readonly _db: OutboxDatabase;

    constructor(name: string = OUTBOX_DB_NAME) {
        this._db = new OutboxDatabase(name);
    }

    /**
     * Stores a card. Idempotent by cardUid: enqueueing the same card again never creates a second entry and
     * never turns a delivered one back into pending.
     */
    async enqueue(input: EnqueueInput): Promise<OutboxEntry> {
        return (await this.enqueueOnce(input)).entry;
    }

    /**
     * `enqueue` that also says whether this call stored the card (`created`) or found it already there. The check and
     * the write share one transaction, so of two simultaneous calls for the same request exactly one gets `created`.
     */
    async enqueueOnce(input: EnqueueInput): Promise<{ entry: OutboxEntry; created: boolean }> {
        const cardUid = isValidCardUid(input.cardUid) ? input.cardUid : newCardUid();
        return this._db.transaction('rw', this._db.entries, async () => {
            const existing = await this._db.entries.get(cardUid);
            if (existing) {
                return { entry: existing, created: false };
            }
            // Same request already stored (e.g. a v0 web that cannot echo cardUid): never a second pending entry.
            const sameRequest = await this._db.entries.where('requestId').equals(input.requestId).first();
            if (sameRequest) {
                return { entry: sameRequest, created: false };
            }

            const data: CardCreatedUpdate = {
                type: 'card-created',
                card: input.card,
                requestId: input.requestId,
                senderTabId: input.senderTabId,
                cardUid,
                accountId: input.accountId,
            };
            const entry: OutboxEntry = {
                cardUid,
                requestId: input.requestId,
                accountId: input.accountId,
                data,
                senderTabId: input.senderTabId,
                createdAt: Date.now(),
                attempts: 0,
                status: 'pending',
                exportNotice: input.exportNotice,
            };
            await this._db.entries.put(entry);
            return { entry, created: true };
        });
    }

    get(cardUid: string): Promise<OutboxEntry | undefined> {
        return this._db.entries.get(cardUid);
    }

    findByRequestId(requestId: string): Promise<OutboxEntry | undefined> {
        return this._db.entries.where('requestId').equals(requestId).first();
    }

    /** Keys of the pending cards stamped with some account, and of those stamped with none. Reads only the indexes. */
    private async _pendingKeysByStamp(): Promise<{ stamped: Set<string>; unstamped: string[] }> {
        const all = await this._db.entries.where('status').equals('pending').primaryKeys();
        const stamped = new Set(
            await this._db.entries
                .where('[status+accountId]')
                .between(['pending', Dexie.minKey], ['pending', Dexie.maxKey])
                .primaryKeys()
        );
        return { stamped, unstamped: all.filter((key) => !stamped.has(key)) };
    }

    private _pendingKeysOf(accountId: string): Promise<string[]> {
        return this._db.entries.where('[status+accountId]').equals(['pending', accountId]).primaryKeys();
    }

    /**
     * Pending cards that can be delivered to the web session of `accountId`, oldest first. `skipOfferedSince`: leaves
     * out the cards offered at or after that time (still in flight). Only the cards returned are read with their media.
     */
    async listPending(accountId?: string, options: { skipOfferedSince?: number } = {}): Promise<OutboxEntry[]> {
        return this._db.transaction('r', this._db.entries, async () => {
            const { unstamped } = await this._pendingKeysByStamp();
            let keys = accountId ? [...(await this._pendingKeysOf(accountId)), ...unstamped] : unstamped;
            if (options.skipOfferedSince !== undefined) {
                const recent = new Set(
                    await this._db.entries.where('lastAttemptAt').aboveOrEqual(options.skipOfferedSince).primaryKeys()
                );
                keys = keys.filter((key) => !recent.has(key));
            }
            const entries = await this._db.entries.bulkGet(keys);
            return entries
                .filter(
                    (entry): entry is OutboxEntry =>
                        !!entry && entry.status === 'pending' && belongsTo(entry, accountId)
                )
                .sort((a, b) => a.createdAt - b.createdAt);
        });
    }

    async counts(accountId?: string): Promise<OutboxCounts> {
        return this._db.transaction('r', this._db.entries, async () => {
            const { stamped, unstamped } = await this._pendingKeysByStamp();
            const mine = accountId
                ? await this._db.entries.where('[status+accountId]').equals(['pending', accountId]).count()
                : 0;
            return { pending: mine + unstamped.length, otherAccounts: stamped.size - mine };
        });
    }

    /**
     * Cards mined before the extension knew any account are unstamped and would belong to whichever account asks
     * first, even later, after a switch. The first account they are offered to keeps them: stamp them with it.
     * Only pending entries are touched. Returns how many were stamped.
     */
    async claimUnstamped(accountId: string): Promise<number> {
        return this._db.transaction('rw', this._db.entries, async () => {
            const { unstamped } = await this._pendingKeysByStamp();
            const open = (await this._db.entries.bulkGet(unstamped)).filter(
                (entry): entry is OutboxEntry => !!entry && entry.status === 'pending' && entry.accountId === undefined
            );
            for (const entry of open) {
                await this._db.entries.put({ ...entry, accountId, data: { ...entry.data, accountId } });
            }
            return open.length;
        });
    }

    async markAttempted(cardUids: string[]): Promise<void> {
        const now = Date.now();
        await this._db.transaction('rw', this._db.entries, async () => {
            for (const cardUid of cardUids) {
                const entry = await this._db.entries.get(cardUid);
                if (entry && entry.status === 'pending') {
                    await this._db.entries.put({ ...entry, attempts: entry.attempts + 1, lastAttemptAt: now });
                }
            }
        });
    }

    /**
     * The web confirmed the card. Resolves the entry by cardUid (v1) or requestId (a v0 web only knows that).
     * A repeated ACK is harmless: it returns the entry with `firstTime: false` and changes nothing.
     */
    async acknowledge(ack: { cardUid?: string; requestId?: string; cardId: string }): Promise<AckResult> {
        return this._db.transaction('rw', this._db.entries, async () => {
            let entry = ack.cardUid ? await this._db.entries.get(ack.cardUid) : undefined;
            if (!entry && ack.requestId) {
                entry = await this._db.entries.where('requestId').equals(ack.requestId).first();
            }
            if (!entry) {
                return { firstTime: false };
            }
            if (entry.status === 'delivered') {
                return { entry, firstTime: false };
            }

            const delivered: OutboxEntry = {
                ...entry,
                status: 'delivered',
                deliveredAt: Date.now(),
                cardId: ack.cardId,
                deckId: entry.data.card?.deckId,
                // The heavy payload (images/audio) stays for a grace period: an ACK can be forged by a page or
                // sent for a card the web then failed to keep. `compactDelivered` drops it later.
                exportNotice: undefined,
            };
            await this._db.entries.put(delivered);
            // The caller still needs the notice and the original deck.
            return { entry: { ...delivered, exportNotice: entry.exportNotice }, firstTime: true };
        });
    }

    /** Drops the media of confirmed cards once the grace period passed. Keeps the identity. Never touches pending. */
    async compactDelivered(graceMs: number = PAYLOAD_GRACE_MS): Promise<number> {
        const limit = Date.now() - graceMs;
        const stale = await this._db.entries
            .where('status')
            .equals('delivered')
            .filter(
                (entry) => (entry.deliveredAt ?? 0) < limit && Object.keys(entry.data.card?.fields ?? {}).length > 0
            )
            .toArray();
        for (const entry of stale) {
            await this._db.entries.put({
                ...entry,
                data: { ...entry.data, card: { fields: {}, deckId: entry.data.card?.deckId } },
            });
        }
        return stale.length;
    }

    /** Drops confirmed records older than the retention window. Never touches pending cards. */
    async purgeDelivered(maxAgeMs: number = DELIVERED_RETENTION_MS): Promise<number> {
        await this.compactDelivered();
        const limit = Date.now() - maxAgeMs;
        const old = await this._db.entries
            .where('status')
            .equals('delivered')
            .filter((entry) => (entry.deliveredAt ?? 0) < limit)
            .primaryKeys();
        await this._db.entries.bulkDelete(old);
        return old.length;
    }

    /**
     * Moves every card of the old storage.local queue (`metheusPendingCardCreates`) into the outbox.
     * Idempotent and loss-free: entries are written first (put-if-absent, with a stable uid derived from the
     * requestId) and the old key is cleared only for items that are safely stored. Items that cannot be
     * migrated stay in the old key. No age limit is applied: the old queue expired cards after one hour.
     */
    async migrateLegacyQueue(
        storage: {
            get(key: string): Promise<Record<string, any>>;
            set(items: Record<string, any>): Promise<void>;
            remove(key: string): Promise<void>;
        },
        accountId?: string
    ): Promise<{ migrated: number; kept: number }> {
        const stored = (await storage.get(LEGACY_QUEUE_STORAGE_KEY))?.[LEGACY_QUEUE_STORAGE_KEY];
        if (!Array.isArray(stored) || stored.length === 0) {
            if (stored !== undefined && !Array.isArray(stored)) {
                // Unknown shape: do not destroy it.
                return { migrated: 0, kept: 1 };
            }
            if (stored !== undefined) {
                await storage.remove(LEGACY_QUEUE_STORAGE_KEY);
            }
            return { migrated: 0, kept: 0 };
        }

        const unmigratable: unknown[] = [];
        let migrated = 0;
        for (const item of stored) {
            const data = item?.data;
            const requestId = typeof item?.requestId === 'string' ? item.requestId : data?.requestId;
            if (
                !item ||
                typeof requestId !== 'string' ||
                !requestId ||
                !data ||
                typeof data.card !== 'object' ||
                !data.card
            ) {
                unmigratable.push(item);
                continue;
            }

            const cardUid = isValidCardUid(data.cardUid) ? data.cardUid : await legacyCardUid(requestId);
            try {
                await this._db.transaction('rw', this._db.entries, async () => {
                    if (
                        (await this._db.entries.get(cardUid)) ||
                        (await this._db.entries.where('requestId').equals(requestId).first())
                    ) {
                        return;
                    }
                    const entry: OutboxEntry = {
                        cardUid,
                        requestId,
                        accountId,
                        data: { ...data, type: 'card-created', requestId, cardUid, accountId },
                        senderTabId: typeof item.senderTabId === 'number' ? item.senderTabId : undefined,
                        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
                        attempts: 0,
                        status: 'pending',
                        migrated: true,
                    };
                    await this._db.entries.put(entry);
                });
                migrated++;
            } catch (e) {
                console.warn('[CardOutbox] Could not migrate a pending card, it stays in the old queue', e);
                unmigratable.push(item);
            }
        }

        if (unmigratable.length === 0) {
            await storage.remove(LEGACY_QUEUE_STORAGE_KEY);
        } else {
            await storage.set({ [LEGACY_QUEUE_STORAGE_KEY]: unmigratable });
        }
        return { migrated, kept: unmigratable.length };
    }

    /** Test helper. */
    async clear(): Promise<void> {
        await this._db.entries.clear();
    }
}
