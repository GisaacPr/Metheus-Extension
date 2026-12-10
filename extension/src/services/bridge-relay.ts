import {
    isKnownBridgeMessageType,
    parseBridgeRequest,
    parseHelloAck,
    type BridgeResponse,
} from '@metheus/common/contracts';

/**
 * The part of the bridge content script that speaks protocol v1 to the page:
 *  - drops (and reports once) any METHEUS_* message nobody defined;
 *  - relays the handshake answer (HELLO_ACK) to the background;
 *  - relays the backpack requests (GET/CLEAR) and posts back a BridgeResponse matched by requestId.
 * The caller has already checked the origin and the source of the event; everything else is validated here.
 */

interface BridgeRelayDeps {
    sendToBackground: (message: Record<string, unknown>) => Promise<any>;
    postToPage: (message: BridgeResponse) => void;
    /** The background has no handshake for this page (it restarted): the content script should say hello again. */
    onNotConnected?: () => void;
    log?: Pick<Console, 'warn'>;
}

const MAX_REPORTED_TYPES = 20;

export const createBridgeRelay = (deps: BridgeRelayDeps) => {
    const reported = new Set<string>();
    const log = deps.log ?? console;

    /** Returns true when the message was consumed (the caller must not look at it again). */
    const handle = (data: unknown): boolean => {
        const type = typeof (data as { type?: unknown } | null)?.type === 'string' ? (data as any).type : '';

        if (type.startsWith('METHEUS_') && !isKnownBridgeMessageType(type)) {
            const label = type.slice(0, 64);
            if (!reported.has(label) && reported.size < MAX_REPORTED_TYPES) {
                reported.add(label);
                log.warn('[Bridge] Dropping unknown message type:', label);
            }
            return true;
        }

        if (type === 'METHEUS_HELLO_ACK') {
            const ack = parseHelloAck(data);
            if (!ack) {
                log.warn('[Bridge] Dropping malformed HELLO_ACK');
                return true;
            }
            deps.sendToBackground({ type: 'METHEUS_HELLO_ACK', protocol: ack.protocol, uid: ack.uid }).catch(
                () => undefined
            );
            return true;
        }

        if (
            type === 'METHEUS_GET_BACKPACK' ||
            type === 'METHEUS_CLEAR_BACKPACK' ||
            type === 'METHEUS_WORDS_SNAPSHOT' ||
            type === 'METHEUS_WORDS_DELTA'
        ) {
            const request = parseBridgeRequest(data);
            if (!request) {
                log.warn('[Bridge] Dropping malformed request', type);
                return true;
            }
            void (async () => {
                let response: any;
                try {
                    response = await deps.sendToBackground(
                        // The request was validated by parseBridgeRequest: it goes on as is.
                        { ...request }
                    );
                } catch {
                    response = { success: false, error: 'extension-unavailable' };
                }
                if (response?.error === 'not-connected') {
                    deps.onNotConnected?.();
                }
                deps.postToPage({
                    type: 'METHEUS_BRIDGE_RESPONSE',
                    requestId: request.requestId,
                    requestType: request.type,
                    success: response?.success === true,
                    words: Array.isArray(response?.words) ? response.words : undefined,
                    immersion: Array.isArray(response?.immersion) ? response.immersion : undefined,
                    wordsVersion: Number.isInteger(response?.wordsVersion) ? response.wordsVersion : undefined,
                    needSnapshot: response?.needSnapshot === true ? true : undefined,
                    error: typeof response?.error === 'string' ? response.error.slice(0, 200) : undefined,
                });
            })();
            return true;
        }

        return false;
    };

    return { handle };
};
