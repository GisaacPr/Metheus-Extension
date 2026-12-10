import {
    AudioErrorCode,
    CardModel,
    CardSavedMessage,
    CopyHistoryItem,
    ExtensionToVideoCommand,
    NotifyErrorMessage,
    PostMineAction,
} from '@metheus/common';
import { humanReadableTime } from '@metheus/common/util';
import { SettingsProvider } from '@metheus/common/settings';
import { v4 as uuidv4 } from 'uuid';
import { IndexedDBCopyHistoryRepository } from '@metheus/common/copy-history';
import { getMetheusSyncService } from './metheus-sync';
import { getCardOutbox, submitMinedCardOnce } from './card-delivery';

const METHEUS_STANDARD_NOTE_TYPE = 'STANDARD' as const;

// Below this the audio is dropped from the card (see `contextAudioUrl`): a failed recording leaves almost nothing.
const MIN_AUDIO_BASE64_LENGTH = 1024;
const CUSTOM_IMAGE_KEYS = ['Image URL', 'imageUrl', 'screenshotUrl'];

/**
 * Mining asked for audio/image (`record`/`screenshot`, which ride along in the card) and they did not arrive: the
 * extension had no permission on the tab, or the capture failed. DRM-protected audio is a known, separate case.
 */
export const isMissingRequestedMedia = (card: CardModel): boolean => {
    const { record, screenshot } = card as CardModel & { record?: boolean; screenshot?: boolean };
    const audioMissing =
        !!record &&
        (card.audio?.base64?.length ?? 0) < MIN_AUDIO_BASE64_LENGTH &&
        card.audio?.error !== AudioErrorCode.drmProtected;
    const customImage = CUSTOM_IMAGE_KEYS.some((key) => !!card.customFieldValues?.[key]?.trim());
    const imageMissing = !!screenshot && !card.image?.base64 && !customImage;
    return audioMissing || imageMissing;
};

export class CardPublisher {
    private readonly _settingsProvider: SettingsProvider;
    // Pestañas cuya exportación masiva se canceló. Es por pestaña: cancelar en una no corta la de otra.
    private readonly _bulkExportCancelledTabs = new Set<number>();

    constructor(settingsProvider: SettingsProvider) {
        this._settingsProvider = settingsProvider;
    }

    markBulkExportStarted(tabId: number) {
        this._bulkExportCancelledTabs.delete(tabId);
    }

    markBulkExportCancelled(tabId: number) {
        this._bulkExportCancelledTabs.add(tabId);
    }

    isBulkExportCancelled(tabId: number) {
        return this._bulkExportCancelledTabs.has(tabId);
    }

    async publish(card: CardModel, postMineAction?: PostMineAction, tabId?: number, src?: string) {
        if (tabId === undefined || src === undefined) {
            return;
        }

        try {
            if (postMineAction === PostMineAction.showAnkiDialog) {
                // There is no Anki dialog in this build, but `showAnkiDialog` is still the default mining action
                // (`clickToMineDefaultAction`, Ctrl+Shift+X, the "Mine subtitle" context menu, the side panel and the
                // mobile overlay). It used to end in a console.log: the media was recorded and the card vanished with
                // no feedback. The closest thing to "mine and review" is the Metheus export (the card lands in the
                // deck, or the Inbox, with its media).
                await this._exportCard(card, src, tabId);
            } else if (postMineAction === PostMineAction.updateLastCard) {
                // Updating the last card is not built: it showed "Update Last Card not supported yet." and dropped
                // what was mined. Exporting it as a new card keeps the work (same reasoning as showAnkiDialog).
                await this._exportCard(card, src, tabId);
            } else if (postMineAction === PostMineAction.exportCard) {
                await this._exportCard(card, src, tabId);
            } else if (postMineAction === PostMineAction.none) {
                this._notifySaved(card, src, tabId);
            }
        } catch (e) {
            this._notifyError(e, src, tabId);
            throw e;
        }
    }

    async publishBulk(card: CardModel, tabId?: number, src?: string) {
        if (tabId === undefined || src === undefined) {
            return;
        }

        if (this.isBulkExportCancelled(tabId)) {
            return;
        }

        await this._exportCardBulk(card, src, tabId);
    }

    private _notifySaved(card: CardModel, src: string, tabId: number) {
        const cardSavedCommand: ExtensionToVideoCommand<CardSavedMessage> = {
            sender: 'asbplayer-extension-to-video',
            message: {
                ...card,
                command: 'card-saved',
                cardName: card.subtitle.text || humanReadableTime(card.mediaTimestamp),
            },
            src: src,
        };

        browser.tabs.sendMessage(tabId, cardSavedCommand);
    }

    /**
     * Export card via Mochila pattern: buffer in extension → broadcast to web app.
     * The web app absorbs the card into IDB → blob sync pushes to B2.
     * Zero API calls, zero Firebase ops.
     */
    private async _exportCard(card: CardModel, src: string | undefined, tabId: number) {
        const settings = await this._settingsProvider.get([
            'metheusEnabled',
            'metheusTargetDeckId',
            'metheusTargetLanguage',
        ]);
        const { metheusEnabled, metheusTargetDeckId, metheusTargetLanguage } = settings;

        if (!metheusEnabled) {
            throw new Error('Metheus integration is disabled. Enable it in extension settings.');
        }

        try {
            console.log('[CardPublisher] Exporting card via mochila:', card.subtitle?.text);

            const syncService = getMetheusSyncService(this._settingsProvider);

            const custom = card.customFieldValues || {};
            const pickCustom = (keys: string[]) => {
                for (const key of keys) {
                    const value = custom[key];
                    if (typeof value === 'string' && value.trim().length > 0) {
                        return value.trim();
                    }
                }
                return '';
            };

            const sourceUrl = card.url || '';
            const imageDataUrl = card.image?.base64
                ? `data:image/${card.image.extension};base64,${card.image.base64}`
                : '';
            const audioDataUrl = card.audio?.base64
                ? `data:audio/${card.audio.extension};base64,${card.audio.base64}`
                : '';
            const audioBase64Length = card.audio?.base64?.length || 0;
            const imageBase64Length = card.image?.base64?.length || 0;
            const requestId = pickCustom(['__ln_requestId', 'requestId', 'RequestId']);
            const effectiveRequestId = requestId || uuidv4();
            const details = pickCustom(['Details', 'details', 'DETAILS']);
            const customImageUrl = pickCustom(['Image URL', 'imageUrl', 'screenshotUrl']);

            if (audioBase64Length > 0 && audioBase64Length < 1024) {
                console.warn('[CardPublisher] Legacy audio payload is too small; dropping contextAudioUrl', {
                    audioBase64Length,
                    requestId,
                });
            }

            console.log('[CardPublisher] Legacy media payload diagnostics', {
                requestId,
                audioBase64Length,
                imageBase64Length,
                hasCustomImageUrl: customImageUrl.length > 0,
            });

            // Outbox first (with its cardUid); the video is told "exported" only when the web confirmed the card.
            await submitMinedCardOnce(
                this._deliveryDeps(syncService),
                {
                    requestId: effectiveRequestId,
                    senderTabId: tabId,
                    exportNotice: this._exportNotice(card, tabId, src, false),
                    card: {
                        fields: {
                            front: card.word || card.subtitle?.text || '',
                            back: card.definition || '',
                            sentence: card.text || card.subtitle?.text || '',
                            source: sourceUrl,
                            url: sourceUrl,
                            phonetic: pickCustom(['Phonetic', 'phonetic', 'IPA']),
                            wordTranslation: pickCustom(['Translation', 'wordTranslation', 'Word Translation']),
                            definitionTranslation: pickCustom([
                                'Definition Translation',
                                'definitionTranslation',
                                'Back Translation',
                            ]),
                            contextTranslation: pickCustom([
                                'Context Translation',
                                'Sentence Translation',
                                'contextTranslation',
                            ]),
                            details,
                            imageUrl: imageDataUrl || customImageUrl,
                            contextAudioUrl: audioBase64Length >= 1024 ? audioDataUrl : '',
                        },
                        deckId: metheusTargetDeckId || '',
                        noteTypeId: METHEUS_STANDARD_NOTE_TYPE,
                        targetLanguage: metheusTargetLanguage || 'en',
                        createdAt: Date.now(),
                    },
                },
                // A resend with the same requestId (popup fallback) stores nothing new: count and log it once.
                () => this._recordMining(syncService, card, effectiveRequestId, 'Failed to save to mining history:')
            );
        } catch (e) {
            console.error('[CardPublisher] Mochila export failed:', e);
            throw e;
        }
    }

    /**
     * Bulk export via Mochila — same as single export but for batch operations.
     */
    private async _exportCardBulk(card: CardModel, src: string | undefined, tabId: number) {
        const settings = await this._settingsProvider.get([
            'metheusEnabled',
            'metheusTargetDeckId',
            'metheusTargetLanguage',
        ]);
        const { metheusEnabled, metheusTargetDeckId, metheusTargetLanguage } = settings;

        if (!metheusEnabled) {
            // Same rule as the single export. Stop the whole run instead of recording every line of the video to
            // throw it away: the video's own cancel also closes the progress dialog of the side panel.
            const error = new Error('Metheus integration is disabled. Enable it in extension settings.');
            this.markBulkExportCancelled(tabId);
            browser.tabs.sendMessage(tabId, {
                sender: 'asbplayer-extension-to-video',
                message: { command: 'cancel-bulk-export' },
                src,
            });
            this._notifyError(error, src ?? '', tabId);
            throw error;
        }

        try {
            const syncService = getMetheusSyncService(this._settingsProvider);

            const custom = card.customFieldValues || {};
            const pickCustom = (keys: string[]) => {
                for (const key of keys) {
                    const value = custom[key];
                    if (typeof value === 'string' && value.trim().length > 0) {
                        return value.trim();
                    }
                }
                return '';
            };

            const sourceUrl = card.url || '';
            const imageDataUrl = card.image?.base64
                ? `data:image/${card.image.extension};base64,${card.image.base64}`
                : '';
            const audioDataUrl = card.audio?.base64
                ? `data:audio/${card.audio.extension};base64,${card.audio.base64}`
                : '';
            const audioBase64Length = card.audio?.base64?.length || 0;
            const imageBase64Length = card.image?.base64?.length || 0;
            const requestId = pickCustom(['__ln_requestId', 'requestId', 'RequestId']);
            const effectiveRequestId = requestId || uuidv4();
            const details = pickCustom(['Details', 'details', 'DETAILS']);
            const customImageUrl = pickCustom(['Image URL', 'imageUrl', 'screenshotUrl']);

            if (audioBase64Length > 0 && audioBase64Length < 1024) {
                console.warn('[CardPublisher] Legacy bulk audio payload is too small; dropping contextAudioUrl', {
                    audioBase64Length,
                    requestId,
                });
            }

            console.log('[CardPublisher] Legacy bulk media payload diagnostics', {
                requestId,
                audioBase64Length,
                imageBase64Length,
                hasCustomImageUrl: customImageUrl.length > 0,
            });

            // Outbox first (with its cardUid). The bulk loop advances on the `card-exported` notice, which the
            // background emits only when the web ACKed the card (the controller times out and moves on if it never does).
            await submitMinedCardOnce(
                this._deliveryDeps(syncService),
                {
                    requestId: effectiveRequestId,
                    senderTabId: tabId,
                    exportNotice: this._exportNotice(card, tabId, src, true),
                    card: {
                        fields: {
                            front: card.word || card.subtitle?.text || '',
                            back: card.definition || '',
                            sentence: card.text || card.subtitle?.text || '',
                            source: sourceUrl,
                            url: sourceUrl,
                            phonetic: pickCustom(['Phonetic', 'phonetic', 'IPA']),
                            wordTranslation: pickCustom(['Translation', 'wordTranslation', 'Word Translation']),
                            definitionTranslation: pickCustom([
                                'Definition Translation',
                                'definitionTranslation',
                                'Back Translation',
                            ]),
                            contextTranslation: pickCustom([
                                'Context Translation',
                                'Sentence Translation',
                                'contextTranslation',
                            ]),
                            details,
                            imageUrl: imageDataUrl || customImageUrl,
                            contextAudioUrl: audioBase64Length >= 1024 ? audioDataUrl : '',
                        },
                        deckId: metheusTargetDeckId || '',
                        noteTypeId: METHEUS_STANDARD_NOTE_TYPE,
                        targetLanguage: metheusTargetLanguage || 'en',
                        createdAt: Date.now(),
                    },
                },
                // A resend with the same requestId (popup fallback) stores nothing new: count and log it once.
                () =>
                    this._recordMining(syncService, card, effectiveRequestId, 'Failed to save bulk to mining history:')
            );
        } catch (e) {
            console.error('[CardPublisher] Bulk mochila export failed:', e);
            throw e;
        }
    }

    /** Streak and mining history for a card stored for the first time. Never fails the (already stored) card. */
    private async _recordMining(
        syncService: ReturnType<typeof getMetheusSyncService>,
        card: CardModel,
        requestId: string,
        warnLabel: string
    ) {
        try {
            await syncService.recordMiningActivity();
        } catch (e) {
            console.warn('[CardPublisher] Failed to update the daily counter:', e);
        }

        // Save to mining history (copy history) so the side panel shows it
        try {
            const copyHistorySettings = await this._settingsProvider.get(['miningHistoryStorageLimit']);
            const copyHistoryRepo = new IndexedDBCopyHistoryRepository(
                copyHistorySettings.miningHistoryStorageLimit ?? 1000
            );
            const copyHistoryItem: CopyHistoryItem = {
                id: requestId,
                timestamp: Date.now(),
                subtitle: card.subtitle,
                surroundingSubtitles: card.surroundingSubtitles || [],
                subtitleFileName: card.subtitleFileName || '',
                word: card.word,
                url: card.url,
                image: card.image,
                audio: card.audio,
                file: card.file,
                mediaTimestamp: card.mediaTimestamp,
            };
            (copyHistoryItem as any).metheusRequestId = requestId;
            await copyHistoryRepo.save(copyHistoryItem);
        } catch (e) {
            console.warn(`[CardPublisher] ${warnLabel}`, e);
        }
    }

    private _deliveryDeps(syncService: ReturnType<typeof getMetheusSyncService>) {
        return {
            settings: this._settingsProvider,
            outbox: getCardOutbox(),
            broadcast: (data: any) => syncService.broadcastUpdate(data),
        };
    }

    /** The `card-exported` message the video gets once the web confirmed the card (no media inside). */
    private _exportNotice(card: CardModel, tabId: number, src: string | undefined, isBulkExport: boolean) {
        const { image, audio, file, ...light } = card as any;
        const cardName = card.subtitle?.text || 'Card';
        return {
            tabId,
            src,
            message: {
                ...light,
                command: 'card-exported',
                cardName: `${cardName}`,
                isBulkExport,
                withoutMedia: isMissingRequestedMedia(card),
            },
        };
    }

    private _notifyError(e: any, src: string, tabId: number) {
        console.error(e);
        const errorString = e instanceof Error ? e.message : String(e);
        const notifyErrorMessage: ExtensionToVideoCommand<NotifyErrorMessage> = {
            sender: 'asbplayer-extension-to-video',
            message: {
                command: 'notify-error',
                message: errorString,
            },
            src: src,
        };
        browser.tabs.sendMessage(tabId, notifyErrorMessage);
    }
}
