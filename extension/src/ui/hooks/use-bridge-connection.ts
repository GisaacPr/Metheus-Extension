import { useEffect, useState } from 'react';

interface BridgeConnectionStatus {
    /** A Metheus page answered the handshake (HELLO_ACK) and is still open. */
    connected: boolean;
    /** Account the page is signed in with, for "connected as ...". */
    accountId?: string;
}

const POLL_MS = 3000;

/** Live connection state of the bridge, refreshed while the popup is open. */
export const useBridgeConnection = (): BridgeConnectionStatus => {
    const [status, setStatus] = useState<BridgeConnectionStatus>({ connected: false });

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            try {
                const response = await browser.runtime.sendMessage({ type: 'METHEUS_GET_CONNECTION' });
                if (!cancelled && response?.success) {
                    setStatus({ connected: !!response.connected, accountId: response.accountId });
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
