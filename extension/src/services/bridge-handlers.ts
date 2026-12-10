import { isValidAccountId, parseBridgeRequest, parseHelloAck, type WordEntry } from '@metheus/common/contracts';
import { isBridgeSender, parseAuthPush, type BridgeSender } from './bridge-guard';
import type { BridgeSession } from './bridge-session';
import { isCardChannelOrigin } from './trusted-origin';

/**
 * What the background does with the messages the bridge relays from a Metheus page, for protocol v1
 * (HELLO_ACK, backpack over the bridge) and for the legacy v0 auth push. Pure decisions over injected
 * dependencies, so v0/v1 combinations can be tested without a browser.
 */

interface BridgeHandlerDeps {
    runtimeId: string | undefined;
    session: BridgeSession;
    getConfiguredUrl: () => Promise<string | undefined>;
    allowLocal: () => boolean;
    sync: {
        waitForCache: () => Promise<void>;
        getBackpackData: () => unknown[];
        clearBackpackData: (wordKeys: string[], revs?: Record<string, number>) => Promise<void>;
        applyWordsSnapshot: (version: number, words: WordEntry[]) => Promise<{ version: number }>;
        applyWordsDelta: (
            baseVersion: number,
            version: number,
            changes: WordEntry[]
        ) => Promise<{ needSnapshot?: boolean; version?: number }>;
    };
    /** Immersion sessions waiting for the web (optional: absent = the backpack carries none). */
    immersion?: {
        list: () => Promise<unknown[]>;
        clear: (receipt: Record<string, number> | undefined) => Promise<void>;
    };
    /**
     * Offers pending cards to the open Metheus pages (the page is alive). `skipInFlight`: not the ones offered a moment
     * ago (a page that just answered the handshake gets every card).
     */
    flushOutbox: (options?: { skipInFlight?: boolean }) => void;
    allow: { auth: () => boolean; hello: () => boolean; backpack: () => boolean };
}

type BridgeReply = { success: boolean; error?: string; [key: string]: unknown };

const rejected: BridgeReply = { success: false, error: 'Rejected' };

/** Origin of the page behind a sender (undefined when the URL cannot be parsed). */
const senderOrigin = (sender: BridgeSender | undefined): string | undefined => {
    try {
        return new URL(sender?.url ?? sender?.origin ?? '').origin;
    } catch {
        return undefined;
    }
};

export const createBridgeHandlers = (deps: BridgeHandlerDeps) => {
    // Handshakes are applied in arrival order, and a request that comes right behind one waits for it: the page
    // posts HELLO_ACK and then asks for its backpack without waiting for an answer.
    let handshakes: Promise<unknown> = Promise.resolve();
    const inHandshakeOrder = <T>(task: () => Promise<T>): Promise<T> => {
        const run = handshakes.then(task, task);
        handshakes = run.catch(() => undefined);
        return run;
    };

    /** v0 pages announce their account with AUTH_PUSH / AUTH_SUCCESS. Only the account id is kept. */
    const acceptLegacyAuth = (tabId: number | undefined, userId: string, origin?: string): Promise<BridgeReply> =>
        inHandshakeOrder(async () => {
            if (!isValidAccountId(userId)) return { success: false, error: 'Invalid account' };
            // A page that already answered the v1 handshake has no business pushing credentials.
            if (await deps.session.isV1(tabId)) return { success: false, error: 'Not used in protocol v1' };
            const result = await deps.session.acknowledge(tabId ?? -1, { uid: userId, protocol: 0, origin });
            if (result.conflict) return { success: false, error: 'account-conflict' };
            // Cards are only offered to tabs that answered a handshake: this page just did, so offer what waits for it.
            deps.flushOutbox();
            return { success: true };
        });

    /** METHEUS_AUTH_PUSH relayed by the bridge content script. */
    const authPush = async (message: unknown, sender: BridgeSender | undefined): Promise<BridgeReply> => {
        if (!isBridgeSender(sender, deps.runtimeId, deps.allowLocal()) || !deps.allow.auth()) {
            return { success: false, error: 'Untrusted origin' };
        }
        const auth = parseAuthPush(message as any);
        if (!auth) return { success: false, error: 'Invalid auth payload' };
        return acceptLegacyAuth(sender?.tab?.id, auth.userId, senderOrigin(sender));
    };

    /** METHEUS_AUTH_SUCCESS from the external channel (chrome only, v0 pages). The caller checked the origin. */
    const authSuccess = async (message: unknown, sender: BridgeSender | undefined): Promise<BridgeReply> => {
        const auth = parseAuthPush(message as any);
        if (!auth || !deps.allow.auth()) return { success: false, error: 'Invalid auth message' };
        return acceptLegacyAuth(sender?.tab?.id, auth.userId);
    };

    /** The page answered our HELLO with the account it is signed in with. */
    const helloAck = async (message: unknown, sender: BridgeSender | undefined): Promise<BridgeReply> => {
        const ack = parseHelloAck(message);
        const tabId = sender?.tab?.id;
        if (
            !isBridgeSender(sender, deps.runtimeId, deps.allowLocal()) ||
            tabId === undefined ||
            !ack ||
            !deps.allow.hello()
        ) {
            return rejected;
        }
        return inHandshakeOrder(async () => {
            // Only the app the extension is configured for may claim to be Metheus (a dev server on another
            // localhost port is not).
            const configuredUrl = await deps.getConfiguredUrl();
            if (
                !isCardChannelOrigin(sender?.url ?? sender?.origin, {
                    configuredUrl,
                    allowLocal: deps.allowLocal(),
                })
            ) {
                return rejected;
            }
            const result = await deps.session.acknowledge(tabId, {
                uid: ack.uid,
                protocol: ack.protocol,
                origin: senderOrigin(sender),
            });
            if (result.conflict) return { success: false, error: 'account-conflict' };
            deps.flushOutbox();
            return { success: true, ...result } as BridgeReply;
        });
    };

    /** GET/CLEAR backpack relayed by the bridge: same operations the external channel offers v0 pages. */
    const backpack = async (message: unknown, sender: BridgeSender | undefined): Promise<BridgeReply> => {
        const request = parseBridgeRequest(message);
        if (!isBridgeSender(sender, deps.runtimeId, deps.allowLocal()) || !request || !deps.allow.backpack())
            return rejected;
        await handshakes;
        const allowed = await deps.session.authorize(sender?.tab?.id, senderOrigin(sender));
        if (!allowed.ok) return { success: false, error: allowed.error };
        await deps.sync.waitForCache();
        if (request.type === 'METHEUS_GET_BACKPACK') {
            // The page asks on every focus: the cards it was offered a moment ago are still on their way.
            deps.flushOutbox({ skipInFlight: true });
            const immersion = deps.immersion ? await deps.immersion.list() : [];
            return {
                success: true,
                words: deps.sync.getBackpackData(),
                ...(immersion.length > 0 ? { immersion } : {}),
            };
        }
        if (request.type === 'METHEUS_WORDS_SNAPSHOT') {
            const { version } = await deps.sync.applyWordsSnapshot(request.version, request.words);
            return { success: true, wordsVersion: version };
        }
        if (request.type === 'METHEUS_WORDS_DELTA') {
            const result = await deps.sync.applyWordsDelta(request.baseVersion, request.version, request.changes);
            // The web must send a snapshot: this is an answer, not a failure of the extension.
            if (result.needSnapshot) {
                return { success: false, error: 'need-snapshot', needSnapshot: true, wordsVersion: result.version };
            }
            return { success: true, wordsVersion: result.version };
        }
        if (request.wordKeys.length > 0) await deps.sync.clearBackpackData(request.wordKeys, request.revs);
        await deps.immersion?.clear(request.immersion);
        return { success: true };
    };

    /** Resolves when every handshake received so far has been applied (use before account-bound writes). */
    const settled = (): Promise<void> =>
        handshakes.then(
            () => undefined,
            () => undefined
        );

    /**
     * Account-bound operations (words, config, stats, backpack) need a page that answered the handshake (v1) or
     * pushed its legacy auth (v0) with the account the extension holds. Returns the refusal, or undefined to go on.
     *
     * `claimedAccountId` is the `accountId` a message names (METHEUS_UPDATE_CONFIG): when present it must be the
     * account THIS tab answered the handshake with, otherwise the message is refused. Absent = judged as before.
     */
    const guard = async (
        sender: BridgeSender | undefined,
        claimedAccountId?: string
    ): Promise<BridgeReply | undefined> => {
        await handshakes;
        const allowed = await deps.session.authorize(sender?.tab?.id, senderOrigin(sender));
        if (!allowed.ok) return { success: false, error: allowed.error };
        if (claimedAccountId !== undefined) {
            const connection = await deps.session.connectionFor(sender?.tab?.id);
            if (connection?.uid !== claimedAccountId) return { success: false, error: 'account-mismatch' };
        }
        return undefined;
    };

    return { authPush, authSuccess, helloAck, backpack, settled, guard };
};
