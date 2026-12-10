/**
 * Bulk export waits for the web's ACK of each card before it moves on (the background emits `card-exported`
 * only after the ACK). If the ACK does not come in time (no Metheus tab, web busy) the loop continues anyway:
 * the card is safe in the outbox and keeps being offered. A notice that arrives after its timeout belongs to an
 * item already left behind and must not advance the loop a second time.
 */
const BULK_ACK_TIMEOUT_MS = 20_000;
/**
 * After an item timed out without any ACK, the web is most likely not there (no Metheus tab open): the next
 * items only wait this long. The first ACK that does arrive restores the normal timeout.
 */
const BULK_ACK_SHORT_TIMEOUT_MS = 1_500;

interface BulkItemKey {
    start: number;
    text: string;
}

const bulkItemMatches = (expected: BulkItemKey, subtitle?: { start?: number; text?: string }): boolean =>
    // Without a subtitle in the notice we cannot tell: accept it (v0 behaviour).
    !subtitle || (subtitle.start === expected.start && subtitle.text === expected.text);

export class BulkAckGate {
    private _expected?: BulkItemKey;
    private _timer?: ReturnType<typeof setTimeout>;
    private _unresponsive = false;

    constructor(
        private readonly _onTimeout: () => void,
        private readonly _timeoutMs: number = BULK_ACK_TIMEOUT_MS,
        private readonly _shortTimeoutMs: number = BULK_ACK_SHORT_TIMEOUT_MS
    ) {}

    get waiting(): boolean {
        return this._expected !== undefined;
    }

    expect(item: BulkItemKey) {
        this.clear();
        this._expected = item;
        const wait = this._unresponsive ? Math.min(this._shortTimeoutMs, this._timeoutMs) : this._timeoutMs;
        this._timer = setTimeout(() => {
            this._timer = undefined;
            this._expected = undefined;
            this._unresponsive = true;
            this._onTimeout();
        }, wait);
    }

    /** True when the notice settles the item being waited for; stale or unrelated notices return false. */
    settle(subtitle?: { start?: number; text?: string }): boolean {
        if (!this._expected || !bulkItemMatches(this._expected, subtitle)) {
            return false;
        }
        this.clear();
        this._unresponsive = false;
        return true;
    }

    clear() {
        if (this._timer) clearTimeout(this._timer);
        this._timer = undefined;
        this._expected = undefined;
    }
}
