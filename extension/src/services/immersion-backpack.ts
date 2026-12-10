import { MAX_IMMERSION_SESSIONS, type ImmersionSession } from '@metheus/common/contracts';

/**
 * Immersion sessions waiting for the web (background only). They live in storage.local under one key, so a
 * restarted service worker keeps them, and go out with the backpack (`METHEUS_GET_BACKPACK` -> `immersion`).
 * The web confirms id -> seconds; a session that grew since then stays with its new total.
 */
const KEY = 'ln_pending_immersion';

interface StorageArea {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
}

type Pending = Record<string, ImmersionSession>;

export class ImmersionBackpack {
    private chain: Promise<unknown> = Promise.resolve();

    constructor(private readonly storage: () => StorageArea = () => (globalThis as any).browser.storage.local) {}

    /** Runs one read-modify-write at a time: two tabs playing must not overwrite each other. */
    private update<T>(fn: (pending: Pending) => T): Promise<T> {
        const next = this.chain.then(async () => {
            const area = this.storage();
            const stored = (await area.get(KEY))[KEY];
            const pending: Pending = stored && typeof stored === 'object' ? { ...(stored as Pending) } : {};
            const before = JSON.stringify(pending);
            const result = fn(pending);
            if (JSON.stringify(pending) !== before) await area.set({ [KEY]: pending });
            return result;
        });
        this.chain = next.catch(() => undefined);
        return next;
    }

    /** Keeps the largest total of each session; past the cap the oldest go first. */
    record(session: ImmersionSession): Promise<void> {
        return this.update((pending) => {
            const current = pending[session.id];
            if (current && current.seconds >= session.seconds) return;
            pending[session.id] = session;
            const ids = Object.keys(pending);
            if (ids.length > MAX_IMMERSION_SESSIONS) {
                ids.sort((a, b) => pending[a].at - pending[b].at)
                    .slice(0, ids.length - MAX_IMMERSION_SESSIONS)
                    .forEach((id) => delete pending[id]);
            }
        });
    }

    list(): Promise<ImmersionSession[]> {
        return this.update((pending) => Object.values(pending));
    }

    /** Another account took over: what was watched belongs to the previous one and never reaches the new one. */
    reset(): Promise<void> {
        return this.update((pending) => {
            for (const id of Object.keys(pending)) delete pending[id];
        });
    }

    /** Drops what the web stored: a session is gone only if it has not grown past the seconds confirmed. */
    clear(receipt: Record<string, number> | undefined): Promise<void> {
        if (!receipt) return Promise.resolve();
        return this.update((pending) => {
            for (const [id, seconds] of Object.entries(receipt)) {
                if (pending[id] && pending[id].seconds <= seconds) delete pending[id];
            }
        });
    }
}

let instance: ImmersionBackpack | undefined;
export const getImmersionBackpack = () => (instance ??= new ImmersionBackpack());
