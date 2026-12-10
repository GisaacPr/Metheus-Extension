import { CardExportedMessage, CopySubtitleMessage, Message, PostMineAction } from '@metheus/common';
import { surroundingSubtitlesAroundInterval } from '@metheus/common/util';
import Binding from '../services/binding';
import { BulkAckGate } from './bulk-ack-gate';

export interface BulkExportStartedPayload extends Message {
    command: 'bulk-export-started';
    total: number;
}

/** A line is waited on at most this many short timeouts while the binding records it (~1 min). */
const MAX_RECORDING_WAITS = 40;

export default class BulkExportController {
    private readonly _context: Binding;
    private _exporting = false;
    private _cancelled = false;
    private _queue: number[] = [];
    private _currentIndex = 0;
    private _inFlight = false;
    /** Times the current line was waited on because the binding was still recording (capped: see _onAckTimeout). */
    private _recordingWaits = 0;
    private readonly _ackGate = new BulkAckGate(() => this._onAckTimeout());
    private _listener?: (
        message: any,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: any) => void
    ) => void;

    constructor(context: Binding) {
        this._context = context;
    }

    bind() {
        if (this._listener) {
            return;
        }

        this._listener = (request: any) => {
            if (!this._exporting || this._cancelled) {
                return false;
            }

            if (
                request?.sender === 'asbplayer-extension-to-video' &&
                request.message &&
                request.message.command === 'card-exported' &&
                request.src === this._context.video.src
            ) {
                const exported = request.message as CardExportedMessage;
                const isBulk = exported.isBulkExport;
                if (!isBulk) {
                    return false;
                }

                // A notice for an item we already moved past (ACK came after the timeout) is not progress.
                if (!this._ackGate.settle(exported.subtitle)) {
                    return false;
                }

                this._inFlight = false;
                this._currentIndex++;

                if (exported.exportError) {
                    console.error('Bulk export error:', exported.exportError);
                } else if (exported.skippedDuplicate) {
                    this._context.subtitleController.notification('info.cardNotExported', {
                        reason: 'Duplicate',
                    });
                } else {
                    this._notifyProgress();
                }

                this._sendNext();
            }

            return false;
        };

        browser.runtime.onMessage.addListener(this._listener);
    }

    unbind() {
        if (this._listener) {
            browser.runtime.onMessage.removeListener(this._listener);
            this._listener = undefined;
        }
    }

    async start() {
        if (this._exporting) {
            return;
        }

        const subtitles = this._context.subtitleController.subtitles;
        if (!subtitles || subtitles.length === 0) {
            return;
        }

        // Compute queue: the non-empty lines of the track on screen. The hidden ones (the native-language track the
        // auto-sync loads as track 1) are not lines the user studies and were exported as cards too.
        const subtitleIndices = subtitles
            .map((s, i) => ({ s, i }))
            .filter(({ s }) => s.text !== '' && (s.track === 0 || s.track === undefined))
            .map(({ i }) => i);

        if (subtitleIndices.length === 0) {
            return;
        }

        // Determine start index using the current subtitle
        const [currentSubtitle] = this._context.subtitleController.currentSubtitle();
        let startQueueIndex = 0;
        if (currentSubtitle) {
            const currentIdx = currentSubtitle.index;
            if (currentIdx >= 0) {
                const found = subtitleIndices.findIndex((i) => i >= currentIdx);
                startQueueIndex = found >= 0 ? found : 0;
            }
        }

        this._queue = startQueueIndex > 0 ? subtitleIndices.slice(startQueueIndex) : subtitleIndices;
        this._currentIndex = 0;
        this._exporting = true;
        this._cancelled = false;
        this._inFlight = false;

        // Inform background (for CardPublisher state) and any UIs (e.g. SidePanel) about start and total
        const startedMessage = {
            sender: 'asbplayerv2',
            message: {
                command: 'bulk-export-started',
                total: this._queue.length,
            },
            src: this._context.video.src,
        };
        browser.runtime.sendMessage(startedMessage).catch(console.error);

        // Kick off first item
        this._sendNext();
    }

    async cancel() {
        if (!this._exporting || this._cancelled) {
            return;
        }

        this._ackGate.clear();
        this._cancelled = true;
        this._exporting = false;
        this._queue = [];
        this._currentIndex = 0;
        this._inFlight = false;

        // Pause video to stop any ongoing recording
        this._context.pause();

        const cancelledMessage = {
            sender: 'asbplayerv2',
            message: {
                command: 'bulk-export-cancelled',
            },
            src: this._context.video.src,
        };
        browser.runtime.sendMessage(cancelledMessage);
    }

    private _sendNext() {
        if (this._inFlight || !this._exporting || this._cancelled) {
            return;
        }

        if (this._currentIndex >= this._queue.length) {
            this._complete();
            return;
        }

        const subtitles = this._context.subtitleController.subtitles;
        if (!subtitles || subtitles.length === 0) {
            this._complete();
            return;
        }

        const nextSubtitle = subtitles[this._queue[this._currentIndex]];
        const around = surroundingSubtitlesAroundInterval(
            subtitles,
            nextSubtitle.start,
            nextSubtitle.end,
            this._context.subtitleController.surroundingSubtitlesCountRadius,
            this._context.subtitleController.surroundingSubtitlesTimeRadius
        );
        const surroundingSubtitles =
            Array.isArray(around.surroundingSubtitles) && around.surroundingSubtitles.length > 0
                ? around.surroundingSubtitles
                : [nextSubtitle];

        const copyMsg: CopySubtitleMessage = {
            command: 'copy-subtitle',
            subtitle: nextSubtitle,
            surroundingSubtitles,
            postMineAction: PostMineAction.exportCard,
            isBulkExport: true,
        };

        this._inFlight = true;
        this._recordingWaits = 0;
        this._ackGate.expect({ start: nextSubtitle.start, text: nextSubtitle.text });
        // Use Binding public wrapper to trigger the record-and-forward flow
        this._context.copySubtitleForBulk(copyMsg).catch(() => {
            // Mining itself failed: the gate's timeout moves on to the next item.
            this._inFlight = false;
        });
    }

    /** No ACK in time: the card is queued in the outbox (it is not lost); keep going with the next one. */
    private _onAckTimeout() {
        if (!this._exporting || this._cancelled) {
            return;
        }
        // The current line is still being recorded (the short timeout is shorter than most lines): the binding
        // drops a mining request while it records, so moving on now would silently skip the next line.
        // Capped, so a recording state that never clears cannot stall the export forever.
        if (this._context.recordingMedia && this._recordingWaits < MAX_RECORDING_WAITS) {
            this._recordingWaits++;
            const subtitle = this._context.subtitleController.subtitles?.[this._queue[this._currentIndex]];
            if (subtitle) {
                this._ackGate.expect({ start: subtitle.start, text: subtitle.text });
                return;
            }
        }
        console.warn('[BulkExport] No ACK from Metheus in time; the card stays queued, moving on');
        this._inFlight = false;
        this._currentIndex++;
        this._sendNext();
    }

    private async _complete() {
        if (!this._exporting) {
            return;
        }
        this._ackGate.clear();
        this._exporting = false;
        this._cancelled = false;
        this._queue = [];
        this._currentIndex = 0;
        this._inFlight = false;

        const completedMessage = {
            sender: 'asbplayerv2',
            message: {
                command: 'bulk-export-completed',
            },
            src: this._context.video.src,
        };
        browser.runtime.sendMessage(completedMessage);
    }

    private _notifyProgress() {
        if (!this._exporting) {
            return;
        }
        const total = this._queue.length;
        const current = Math.min(this._currentIndex, total);
        this._context.subtitleController.notification('info.exportedCard', {
            result: `${current}/${total}`,
        });
    }
}
