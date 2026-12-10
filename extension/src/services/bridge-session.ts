import { negotiateProtocol, PROTOCOL_VERSION, speaksV1 } from '@metheus/common/contracts';

/**
 * Who the extension is talking to through the bridge.
 *
 * "Connected" means a Metheus page answered the HELLO (v1) or pushed its legacy auth (v0). Each connection is
 * bound to a tab, so closing or leaving the page disconnects. The account (uid) the page announced is the only
 * identity the extension keeps: when it changes, everything cached for the previous account is dropped.
 */

export interface BridgeConnection {
    uid: string;
    /** Negotiated protocol: 1 for a HELLO_ACK, 0 for a legacy page that pushed auth. */
    protocol: number;
    at: number;
    /** Origin of the page that answered. A tab that later shows another origin no longer holds the handshake. */
    origin?: string;
}

interface BridgeSessionDeps {
    getAccountId: () => Promise<string | undefined>;
    /** Persists the account and the "integration on" flag. */
    saveAccount: (uid: string) => Promise<void>;
    /** Drops what belongs to the previous account (word cache, pending words, cached config, stats). */
    onAccountChanged: (previous: string, next: string) => Promise<void>;
    /** Optional persistence of the connections across service worker restarts. */
    load?: () => Promise<Record<string, BridgeConnection> | undefined>;
    save?: (connections: Record<string, BridgeConnection>) => Promise<void>;
    /** Optional: tells whether a tab still exists and still shows a Metheus page. */
    isTabAlive?: (tabId: number) => Promise<boolean>;
    now?: () => number;
}

interface AckResult {
    protocol: number;
    accountChanged: boolean;
    /** The ACK was refused: another open tab still holds the current (different) account. Nothing changed. */
    conflict?: boolean;
}

interface ConnectionStatus {
    connected: boolean;
    accountId?: string;
    protocol?: number;
}

export class BridgeSession {
    private readonly _connections = new Map<number, BridgeConnection>();
    private _chain: Promise<unknown> = Promise.resolve();
    private _loading: Promise<void> | undefined;

    constructor(private readonly _deps: BridgeSessionDeps) {}

    /** Resolves when every acknowledgement received so far has been applied. */
    whenIdle(): Promise<void> {
        return this._chain.then(
            () => undefined,
            () => undefined
        );
    }

    private _enqueue<T>(task: () => Promise<T>): Promise<T> {
        // The task is registered synchronously: anything that calls whenIdle() afterwards waits for it.
        const run = this._chain.then(task, task);
        this._chain = run.catch(() => undefined);
        return run;
    }

    /** Every caller waits for the same load: a request right after a restart must not see an empty map. */
    private _ensureLoaded(): Promise<void> {
        this._loading ??= (async () => {
            try {
                const stored = await this._deps.load?.();
                if (stored) {
                    for (const [key, value] of Object.entries(stored)) {
                        const tabId = Number(key);
                        if (Number.isInteger(tabId) && value && typeof value.uid === 'string') {
                            // A connection acknowledged while loading is newer than the stored one.
                            if (!this._connections.has(tabId)) this._connections.set(tabId, value);
                        }
                    }
                }
            } catch {
                // Without persistence the page simply answers the next HELLO.
            }
        })();
        return this._loading;
    }

    private async _persist() {
        try {
            await this._deps.save?.(Object.fromEntries(this._connections));
        } catch {
            // Best effort.
        }
    }

    /**
     * A page confirmed it speaks to this extension. `uid` is the account it is signed in with.
     * If the account is different from the one the extension held, the old account's data is cleared FIRST.
     */
    acknowledge(tabId: number, ack: { uid: string; protocol: number; origin?: string }): Promise<AckResult> {
        return this._enqueue(async () => {
            await this._ensureLoaded();
            const protocol = Math.max(0, negotiateProtocol(PROTOCOL_VERSION, ack.protocol));
            const previous = await this._deps.getAccountId();
            let accountChanged = false;
            if (previous && previous !== ack.uid) {
                // Two tabs signed in with different accounts must not wipe each other's data in a loop every time
                // one of them says hello again: the account already held wins while one of its tabs is open.
                if (await this._otherLiveTabHolds(tabId, previous)) {
                    return { protocol, accountChanged: false, conflict: true };
                }
                await this._deps.onAccountChanged(previous, ack.uid);
                accountChanged = true;
                // Tabs signed in with the old account are no longer valid peers.
                for (const [id, connection] of this._connections) {
                    if (id !== tabId && connection.uid !== ack.uid) this._connections.delete(id);
                }
            }
            if (previous !== ack.uid) {
                await this._deps.saveAccount(ack.uid);
            }
            this._connections.set(tabId, {
                uid: ack.uid,
                protocol,
                at: (this._deps.now ?? Date.now)(),
                ...(ack.origin ? { origin: ack.origin } : {}),
            });
            await this._persist();
            return { protocol, accountChanged };
        });
    }

    private async _otherLiveTabHolds(tabId: number, uid: string): Promise<boolean> {
        for (const [id, connection] of [...this._connections]) {
            if (id === tabId || connection.uid !== uid) continue;
            try {
                if ((await this._deps.isTabAlive?.(id)) ?? true) return true;
            } catch {
                // The tab is gone.
            }
            this._connections.delete(id);
        }
        return false;
    }

    forget(tabId: number): Promise<void> {
        return this._enqueue(async () => {
            await this._ensureLoaded();
            if (this._connections.delete(tabId)) await this._persist();
        });
    }

    /** The connection of one tab, or undefined when that page never answered the handshake. */
    async connectionFor(tabId: number | undefined): Promise<BridgeConnection | undefined> {
        await this.whenIdle();
        await this._ensureLoaded();
        return tabId === undefined ? undefined : this._connections.get(tabId);
    }

    /** True when the tab is a v1 session (it answered HELLO). Legacy v0 pages are not. */
    async isV1(tabId: number | undefined): Promise<boolean> {
        return speaksV1((await this.connectionFor(tabId))?.protocol);
    }

    /**
     * A tab may use the account-bound requests (backpack) when its page answered the handshake with the account the
     * extension currently holds. Returns the reason when it may not.
     */
    async authorize(tabId: number | undefined, origin?: string): Promise<{ ok: true } | { ok: false; error: string }> {
        const connection = await this.connectionFor(tabId);
        if (!connection) return { ok: false, error: 'not-connected' };
        // The tab navigated to another origin since the handshake (or the origin could not be established):
        // the handshake does not carry over, the new page has to answer its own HELLO.
        if (connection.origin && origin !== connection.origin) {
            await this.forget(tabId as number);
            return { ok: false, error: 'not-connected' };
        }
        const account = await this._deps.getAccountId();
        if (account && connection.uid !== account) return { ok: false, error: 'account-mismatch' };
        return { ok: true };
    }

    /** Live status for the UI: connected when at least one living tab answered the handshake. */
    async status(): Promise<ConnectionStatus> {
        await this.whenIdle();
        await this._ensureLoaded();
        let dropped = false;
        let best: BridgeConnection | undefined;
        for (const [tabId, connection] of [...this._connections]) {
            let alive = true;
            try {
                alive = (await this._deps.isTabAlive?.(tabId)) ?? true;
            } catch {
                alive = false;
            }
            if (!alive) {
                this._connections.delete(tabId);
                dropped = true;
                continue;
            }
            if (!best || connection.at > best.at) best = connection;
        }
        if (dropped) await this._persist();
        return best ? { connected: true, accountId: best.uid, protocol: best.protocol } : { connected: false };
    }
}
