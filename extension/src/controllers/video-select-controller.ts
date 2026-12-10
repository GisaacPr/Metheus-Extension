import {
    CaptureVisibleTabMessage,
    ForegroundToExtensionCommand,
    OpenAsbplayerSettingsMessage,
    SubtitleFile,
    TabToExtensionCommand,
    VideoSelectModeConfirmMessage,
} from '@metheus/common';
import { SettingsProvider } from '@metheus/common/settings';
import { VideoElement } from '../ui/components/VideoSelectUi';
import Binding from '../services/binding';
import { bindingForVideoElementId } from './video-element-id';
import UiFrame from '../services/ui-frame';
import { fetchLocalization } from '../services/localization-fetcher';
import { ExtensionSettingsStorage } from '../services/extension-settings-storage';

export default class VideoSelectController {
    private readonly _bindings: Binding[];
    private readonly _frame: UiFrame;
    private readonly _settings: SettingsProvider = new SettingsProvider(new ExtensionSettingsStorage());
    private _subtitleFiles?: SubtitleFile[];
    // The bindings listed in the dialog, in the order of their VideoElement.id: confirm picks from this snapshot.
    private _listedBindings: Binding[] = [];

    private messageListener?: (
        request: any,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: any) => void
    ) => void;

    constructor(bindings: Binding[]) {
        this._bindings = bindings;
        this._frame = new UiFrame(
            async (lang) => `<!DOCTYPE html>
                <html lang="en">
                <head>
                    <meta charset="utf-8" />
                    <meta name="viewport" content="width=device-width, initial-scale=1" />
                    <title>asbplayer - Video Select</title>
                    <style>
                        @import url(${browser.runtime.getURL('/fonts/fonts.css')});
                    </style>
                </head>
                <body>
                    <div id="root" style="width:100%;height:100vh;"></div>
                    <script type="application/json" id="loc">${JSON.stringify(await fetchLocalization(lang))}</script>
                    <script type="module" src="${browser.runtime.getURL('/video-select-ui.js')}"></script>
                </body>
            </html>`
        );
    }

    bind() {
        this.messageListener = (
            request: any,
            sender: Browser.runtime.MessageSender,
            sendResponse: (response?: any) => void
        ) => {
            if (request.sender !== 'asbplayer-extension-to-video') {
                return;
            }

            switch (request.message.command) {
                case 'toggle-video-select':
                    this._trigger(false, request.message.fromAsbplayerId, request.src, request.message.subtitleFiles);
                    break;
                case 'copy-subtitle':
                case 'toggle-recording':
                case 'take-screenshot':
                    if (this._bindings.find((b) => b.synced) === undefined) {
                        this._trigger(true);
                    }
                    break;
                case 'subtitles':
                    this._hideUi();
                    break;
                default:
                // ignore
            }
        };

        browser.runtime.onMessage.addListener(this.messageListener);
    }

    unbind() {
        this._frame.unbind();

        if (this.messageListener) {
            browser.runtime.onMessage.removeListener(this.messageListener);
            this.messageListener = undefined;
        }
    }

    private async _trigger(
        openedFromMiningCommand: boolean,
        fromAsbplayerId?: string,
        targetSrc?: string,
        subtitleFiles?: SubtitleFile[]
    ) {
        if (targetSrc !== undefined) {
            var binding = this._bindings.find((b) => b.video.src === targetSrc);

            if (binding !== undefined && binding.subscribed) {
                if (subtitleFiles !== undefined) {
                    binding.loadSubtitles(await this._filesForSubtitleFiles(subtitleFiles), false, fromAsbplayerId);
                } else {
                    binding.showVideoDataDialog(openedFromMiningCommand, fromAsbplayerId);
                }
            }
        } else if (this._bindings.length === 1) {
            // Special case - skip video select dialog since there is only one element
            const binding = this._bindings[0];

            if (binding.subscribed) {
                if (subtitleFiles !== undefined) {
                    binding.loadSubtitles(await this._filesForSubtitleFiles(subtitleFiles), false);
                } else {
                    binding.showVideoDataDialog(openedFromMiningCommand);
                }
            }
        } else if (this._bindings.length > 1) {
            // Toggle on
            this._showUi(openedFromMiningCommand);
            this._subtitleFiles = subtitleFiles;
        }
    }

    private async _showUi(openedFromMiningCommand: boolean) {
        const captureVisibleTabCommand: ForegroundToExtensionCommand<CaptureVisibleTabMessage> = {
            sender: 'asbplayer-foreground',
            message: { command: 'capture-visible-tab' },
        };

        const tabImageDataUrl = (await browser.runtime.sendMessage(captureVisibleTabCommand)) as string | undefined;
        const listedBindings = [...this._bindings];
        const videoElementPromises: Promise<VideoElement>[] = listedBindings.map(async (b, index) => {
            return {
                // The src is '' for a video fed by <source> children: the index identifies it instead.
                id: String(index),
                src: b.video.currentSrc || b.video.src,
                // No capture (permission refused): the list is still shown, without thumbnails. An image that never
                // loads would leave cropAndResize pending forever.
                imageDataUrl: typeof tabImageDataUrl === 'string' ? await b.cropAndResize(tabImageDataUrl) : '',
            };
        });

        const videoElements: VideoElement[] = [];

        for (const p of videoElementPromises) {
            videoElements.push(await p);
        }

        this._listedBindings = listedBindings;
        const client = await this._prepareAndShowFrame();
        const themeType = await this._settings.getSingle('themeType');
        client.updateState({ open: true, themeType, videoElements, openedFromMiningCommand });
    }

    private async _prepareAndShowFrame() {
        this._frame.language = await this._settings.getSingle('language');
        const isNewClient = await this._frame.bind();
        const client = await this._frame.client();

        if (isNewClient) {
            client.onMessage(async (message) => {
                if (message.command === 'confirm') {
                    client.updateState({ open: false });
                    this._frame.hide();
                    const binding = bindingForVideoElementId(
                        this._listedBindings,
                        this._bindings,
                        (message as VideoSelectModeConfirmMessage).selectedVideoElementId
                    );
                    if (binding !== undefined) {
                        if (this._subtitleFiles === undefined) {
                            binding.showVideoDataDialog(false);
                        } else {
                            binding.loadSubtitles(await this._filesForSubtitleFiles(this._subtitleFiles), false);
                            this._subtitleFiles = undefined;
                        }
                    }
                } else if (message.command === 'openSettings') {
                    const openSettingsCommand: TabToExtensionCommand<OpenAsbplayerSettingsMessage> = {
                        sender: 'asbplayer-video-tab',
                        message: {
                            command: 'open-asbplayer-settings',
                        },
                    };
                    browser.runtime.sendMessage(openSettingsCommand);
                } else if (message.command === 'cancel') {
                    client.updateState({ open: false });
                    this._frame.hide();
                    this._subtitleFiles = undefined;
                }
            });
        }

        this._frame.show();
        return client;
    }

    private async _hideUi() {
        if (this._frame.hidden) {
            return;
        }

        const client = await this._frame.client();
        client.updateState({ open: false });
        this._frame.hide();
    }

    private async _filesForSubtitleFiles(subtitleFiles: SubtitleFile[]) {
        const filePromises = subtitleFiles.map(
            async (f) => new File([await (await fetch('data:text/plain;base64,' + f.base64)).blob()], f.name)
        );
        return await Promise.all(filePromises);
    }
}
