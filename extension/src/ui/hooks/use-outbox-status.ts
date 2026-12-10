import { useEffect, useState } from 'react';

interface OutboxStatus {
    /** Cards waiting for the web, for the current account. */
    pending: number;
    /** Cards waiting that belong to another account (kept, not delivered here). */
    otherAccounts: number;
}

const POLL_MS = 3000;

/** "N pending cards" of the mined-card outbox, refreshed while the popup is open. */
export const useOutboxStatus = (): OutboxStatus => {
    const [status, setStatus] = useState<OutboxStatus>({ pending: 0, otherAccounts: 0 });

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            try {
                const response = await browser.runtime.sendMessage({ type: 'METHEUS_OUTBOX_STATUS' });
                if (!cancelled && response?.success) {
                    setStatus({ pending: response.pending ?? 0, otherAccounts: response.otherAccounts ?? 0 });
                }
            } catch {
                // The background may be waking up: the next poll will get it.
            }
        };
        void load();
        const interval = window.setInterval(load, POLL_MS);
        return () => {
            cancelled = true;
            window.clearInterval(interval);
        };
    }, []);

    return status;
};
