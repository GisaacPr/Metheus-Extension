import type { CardExportedMessage, CardSavedMessage, CardUpdatedMessage } from '@metheus/common';

/** A notice stays on the video for 3 s (see `SubtitleController.notification`); the next one waits for that, and a beat. */
export const NOTICE_VISIBLE_MS = 3300;

export interface Notice {
    /** Two waiting notices with the same key are the same notice: the newer replaces the older. */
    key: string;
    locKey: string;
    replacements?: { [key: string]: string };
}

/**
 * Shows one notice at a time. The video has a single notice slot, so a second notice used to wipe the first one:
 * the "Exported card" toast covered the error that said why the card had no audio. Here each notice is seen for its
 * 3 s before the next one replaces it.
 */
export class NoticeQueue {
    private _pending: Notice[] = [];
    private _timer: ReturnType<typeof setTimeout> | undefined;
    private _freeAt = 0;

    constructor(private readonly _render: (notice: Notice) => void) {}

    /** `immediate` is for bursts (a bulk export emits one per card): they must not pile up behind the 3 s rule. */
    show(notice: Notice, { immediate = false }: { immediate?: boolean } = {}) {
        if (immediate) {
            this._render(notice);
            return;
        }

        // Mining the same line seven times in a row waits as one notice, not seven.
        const waiting = this._pending.findIndex((other) => other.key === notice.key);

        if (waiting >= 0) {
            this._pending[waiting] = notice;
        } else {
            this._pending.push(notice);
        }

        this._flush();
    }

    clear() {
        clearTimeout(this._timer);
        this._timer = undefined;
        this._pending = [];
    }

    private _flush() {
        const next = this._pending[0];

        if (this._timer !== undefined || next === undefined) {
            return;
        }

        const wait = this._freeAt - Date.now();

        if (wait > 0) {
            this._timer = setTimeout(() => {
                this._timer = undefined;
                this._flush();
            }, wait);
            return;
        }

        this._pending.shift();
        this._freeAt = Date.now() + NOTICE_VISIBLE_MS;
        this._render(next);
        this._flush();
    }
}

/** The notice for a card that was updated, exported or saved. An export that lost its audio/image says so. */
export const cardNotice = (
    message: CardUpdatedMessage | CardExportedMessage | CardSavedMessage,
    copyToClipboardOnMine: boolean
): Notice => {
    let locKey: string;

    switch (message.command) {
        case 'card-updated':
            locKey = 'info.updatedCard';
            break;
        case 'card-exported':
            locKey = message.withoutMedia ? 'info.exportedCardWithoutMedia' : 'info.exportedCard';
            break;
        case 'card-saved':
            // "Copiado" only when it was copied (copyToClipboardOnMine); otherwise it was only saved.
            locKey = copyToClipboardOnMine ? 'info.copiedSubtitle2' : 'info.savedTimestamp';
            break;
    }

    return { key: locKey, locKey, replacements: { result: message.cardName, timestamp: message.cardName } };
};

export const errorNotice = (message: string): Notice => ({
    key: `error:${message}`,
    locKey: 'info.error',
    replacements: { message },
});
