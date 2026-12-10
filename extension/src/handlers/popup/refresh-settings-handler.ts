import {
    Command,
    ExtensionToAsbPlayerCommand,
    ExtensionToVideoCommand,
    Message,
    SettingsUpdatedMessage,
} from '@metheus/common';
import TabRegistry from '../../services/tab-registry';

export default class RefreshSettingsHandler {
    private readonly _tabRegistry: TabRegistry;
    constructor(tabRegistry: TabRegistry) {
        this._tabRegistry = tabRegistry;
    }

    get sender() {
        return [
            'asbplayer-popup',
            'asbplayer-settings',
            'asbplayer-mobile-overlay',
            'asbplayer-video',
            'asbplayer-video-tab',
        ];
    }

    get command() {
        return 'settings-updated';
    }

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender) {
        this._tabRegistry.publishCommandToVideoElements((videoElement) => {
            const settingsUpdatedCommand: ExtensionToVideoCommand<SettingsUpdatedMessage> = {
                sender: 'asbplayer-extension-to-video',
                message: {
                    command: 'settings-updated',
                },
                src: videoElement.src,
            };
            return settingsUpdatedCommand;
        });
        this._tabRegistry.publishCommandToAsbplayers({
            commandFactory: () => {
                const settingsUpdatedCommand: ExtensionToAsbPlayerCommand<SettingsUpdatedMessage> = {
                    sender: 'asbplayer-extension-to-player',
                    message: {
                        command: 'settings-updated',
                    },
                };
                return settingsUpdatedCommand;
            },
        });
        browser.tabs.query({}).then((tabs) => {
            for (const t of tabs) {
                if (t.id !== undefined) {
                    browser.tabs
                        .sendMessage(t.id, {
                            sender: 'asbplayer-extension-to-video',
                            message: {
                                command: 'settings-updated',
                            },
                        })
                        .catch(() => {
                            // ignore
                        });
                }
            }
        });
        return false;
    }
}
