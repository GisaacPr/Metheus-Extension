import type { BridgeConnection } from './bridge-session';
import type { BroadcastTabDecision } from './metheus-sync';

/**
 * Which Metheus tab may receive what the extension pushes to the web (`METHEUS_BACKPACK_UPDATED`: mined cards, live
 * word updates, settings, "new data" signals).
 *
 * Why this exists: with the per-user database on the web (`MetheusDB_{uid}`), a page writes whatever it receives into
 * the database of the account it is signed in with. Pushing to every open Metheus tab would let a second tab, signed
 * in with another account, save the first account's cards and words into its own database. So a push goes only to
 * tabs that answered the handshake with the account the data belongs to:
 *  - a mined card -> the account it is stamped with (`accountId`);
 *  - everything else -> the account the extension currently holds.
 * Nothing is lost by skipping a tab: pending cards stay in the outbox and are offered again after the next handshake.
 *
 * A tab that is let through is told the account of ITS handshake (`{ accountId }`): `broadcastUpdate` stamps it on live
 * word and settings pushes, so the web can drop one that arrives in the milliseconds after an account switch.
 */

interface RoutingTab {
    id?: number;
    url?: string;
}

interface BroadcastRoutingDeps {
    getAccountId: () => Promise<string | undefined>;
    connectionFor: (tabId: number | undefined) => Promise<BridgeConnection | undefined>;
}

const originOf = (url: string | undefined): string | undefined => {
    try {
        return new URL(url ?? '').origin;
    } catch {
        return undefined;
    }
};

/** The account a pushed payload belongs to, or undefined when none is known (nothing may be pushed then). */
export const accountForPush = async (
    data: unknown,
    getAccountId: BroadcastRoutingDeps['getAccountId']
): Promise<string | undefined> => {
    const stamped = (data as { type?: unknown; accountId?: unknown } | undefined)?.accountId;
    if ((data as { type?: unknown } | undefined)?.type === 'card-created' && typeof stamped === 'string' && stamped) {
        return stamped;
    }
    return getAccountId();
};

export const createBroadcastTabFilter = (deps: BroadcastRoutingDeps) => {
    return async (tab: RoutingTab, data: unknown): Promise<BroadcastTabDecision> => {
        const target = await accountForPush(data, deps.getAccountId);
        if (!target) return false;
        const connection = await deps.connectionFor(tab.id);
        if (!connection || connection.uid !== target) return false;
        // The tab went to another origin after the handshake: that handshake does not carry over.
        if (connection.origin && tab.url && originOf(tab.url) !== connection.origin) return false;
        return { accountId: connection.uid };
    };
};
