import ImageCapturer from '../../services/image-capturer';
import {
    AudioModel,
    Command,
    ImageModel,
    Message,
    RecordMediaAndForwardSubtitleMessage,
    VideoToExtensionCommand,
    ExtensionToVideoCommand,
    ScreenshotTakenMessage,
    CardModel,
    AudioErrorCode,
    ImageErrorCode,
} from '@metheus/common';
import { SettingsProvider } from '@metheus/common/settings';
import { CardPublisher } from '../../services/card-publisher';
import AudioRecorderService, { DrmProtectedStreamError } from '../../services/audio-recorder-service';

export default class RecordMediaHandler {
    private readonly _audioRecorder: AudioRecorderService;
    private readonly _imageCapturer: ImageCapturer;
    private readonly _cardPublisher: CardPublisher;
    private readonly _settingsProvider: SettingsProvider;

    constructor(
        audioRecorder: AudioRecorderService,
        imageCapturer: ImageCapturer,
        cardPublisher: CardPublisher,
        settingsProvider: SettingsProvider
    ) {
        this._audioRecorder = audioRecorder;
        this._imageCapturer = imageCapturer;
        this._cardPublisher = cardPublisher;
        this._settingsProvider = settingsProvider;
    }

    get sender() {
        return 'asbplayer-video';
    }

    get command() {
        return 'record-media-and-forward-subtitle';
    }

    async handle(command: Command<Message>, sender: Browser.runtime.MessageSender) {
        const senderTab = sender.tab!;
        const recordMediaCommand = command as VideoToExtensionCommand<RecordMediaAndForwardSubtitleMessage>;
        await this._recordAndForward(recordMediaCommand, sender, senderTab);
    }

    private async _recordAndForward(
        recordMediaCommand: VideoToExtensionCommand<RecordMediaAndForwardSubtitleMessage>,
        sender: Browser.runtime.MessageSender,
        senderTab: Browser.tabs.Tab
    ) {
        const subtitle = recordMediaCommand.message.subtitle;
        let audioPromise = undefined;
        let imagePromise = undefined;
        let imageModel: ImageModel | undefined = undefined;
        let audioModel: AudioModel | undefined = undefined;
        let encodeAsMp3 = false;
        let audioStartFailed = false;

        if (recordMediaCommand.message.record) {
            const time =
                (subtitle.end - subtitle.start) / recordMediaCommand.message.playbackRate +
                recordMediaCommand.message.audioPaddingEnd;

            // `showAnkiDialog` (the default mining action) exports like `exportCard`, so it honours preferMp3 too.
            encodeAsMp3 = await this._settingsProvider.getSingle('preferMp3');

            try {
                audioPromise = this._audioRecorder.startWithTimeout(time, encodeAsMp3, {
                    src: recordMediaCommand.src,
                    tabId: sender.tab?.id!,
                });
            } catch (e) {
                console.warn('[RecordMediaHandler] Audio start failed, continuing without audio', e);
                audioStartFailed = true;
            }
        }

        if (recordMediaCommand.message.screenshot) {
            const { maxWidth, maxHeight, rect, frameId } = recordMediaCommand.message;
            imagePromise = this._imageCapturer.capture(
                senderTab.id!,
                recordMediaCommand.src,
                Math.min(subtitle.end - subtitle.start, recordMediaCommand.message.imageDelay),
                { maxWidth, maxHeight, rect, frameId }
            );
            imagePromise
                .finally(() => {
                    const screenshotTakenCommand: ExtensionToVideoCommand<ScreenshotTakenMessage> = {
                        sender: 'asbplayer-extension-to-video',
                        message: {
                            command: 'screenshot-taken',
                        },
                        src: recordMediaCommand.src,
                    };
                    browser.tabs.sendMessage(senderTab.id!, screenshotTakenCommand);
                })
                // The failure is handled below (`await imagePromise`); this derived promise must not be left rejected.
                .catch(() => undefined);
        }

        if (audioPromise) {
            const {
                audioPaddingStart: paddingStart,
                audioPaddingEnd: paddingEnd,
                playbackRate,
            } = recordMediaCommand.message;
            const baseAudioModel: AudioModel = {
                base64: '',
                extension: encodeAsMp3 ? 'mp3' : 'webm',
                paddingStart,
                paddingEnd,
                playbackRate,
            };

            try {
                const audioBase64 = await audioPromise;
                audioModel = {
                    ...baseAudioModel,
                    base64: audioBase64,
                };
            } catch (e) {
                if (e instanceof DrmProtectedStreamError) {
                    audioModel = {
                        ...baseAudioModel,
                        error: AudioErrorCode.drmProtected,
                    };
                } else {
                    console.warn('[RecordMediaHandler] Audio capture failed after start, continuing without audio', e);
                    audioModel = undefined;
                }
            }
        } else if (audioStartFailed) {
            audioModel = {
                base64: '',
                extension: encodeAsMp3 ? 'mp3' : 'webm',
                paddingStart: recordMediaCommand.message.audioPaddingStart,
                paddingEnd: recordMediaCommand.message.audioPaddingEnd,
                playbackRate: recordMediaCommand.message.playbackRate,
                error: AudioErrorCode.drmProtected,
            };
        }

        if (imagePromise) {
            try {
                await imagePromise;

                // Use the last screenshot taken to allow user to re-take screenshot while audio is recording
                imageModel = {
                    base64: this._imageCapturer.lastImageBase64!,
                    extension: 'jpeg',
                };
            } catch (e) {
                console.error(e);
                imageModel = {
                    base64: '',
                    extension: 'jpeg',
                    error: ImageErrorCode.captureFailed,
                };
            }
        }

        const { isBulkExport, ...messageWithoutBulkFlag } = recordMediaCommand.message;
        const card: CardModel = {
            image: imageModel,
            audio: audioModel,
            ...messageWithoutBulkFlag,
        };

        // publish() already shows the error on the video before rethrowing; nothing else awaits this promise.
        if (isBulkExport) {
            this._cardPublisher
                .publishBulk(card, senderTab.id!, recordMediaCommand.src)
                .catch((e) => console.warn('[RecordMediaHandler] Bulk export failed', e));
        } else {
            this._cardPublisher
                .publish(card, recordMediaCommand.message.postMineAction, senderTab.id!, recordMediaCommand.src)
                .catch((e) => console.warn('[RecordMediaHandler] Publishing the card failed', e));
        }
    }
}
