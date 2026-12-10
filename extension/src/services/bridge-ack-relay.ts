/**
 * Relays a card ACK from the web page to the background.
 *
 * The web stops re-offering a card once it sent its ACK, so a relay that fails (service worker unreachable) has no
 * other chance: the keys are forgotten (a re-offer of the card is relayed again) and ONE retry runs shortly after, when
 * a sleeping service worker is awake. A card whose ACK never reaches the background stays pending there.
 */
const ACK_RELAY_RETRY_MS = 2000;

export const relayCardAck = (
    send: (message: Record<string, unknown>) => Promise<unknown>,
    message: Record<string, unknown>,
    keys: string[],
    ackedKeys: Set<string>,
    isRetry = false,
    retryMs = ACK_RELAY_RETRY_MS
): void => {
    send(message).then(
        () => {
            if (isRetry) {
                for (const key of keys) {
                    ackedKeys.add(key);
                }
            }
        },
        () => {
            for (const key of keys) {
                ackedKeys.delete(key);
            }
            if (!isRetry) {
                setTimeout(() => relayCardAck(send, message, keys, ackedKeys, true, retryMs), retryMs);
            }
        }
    );
};
