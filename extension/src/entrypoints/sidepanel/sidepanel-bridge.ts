import { ExtensionSettingsStorage } from '@/services/extension-settings-storage';
import { ExtensionGlobalStateProvider } from '@/services/extension-global-state-provider';
import type {
    ExtensionVersionMessage,
    GetSettingsMessage,
    SetSettingsMessage,
    SetActiveProfileMessage,
    AddProfileMessage,
    RemoveProfileMessage,
    GetGlobalStateMessage,
    SetGlobalStateMessage,
} from '@metheus/common';

export function setupSidePanelBridge(): () => void {
    const settingsStorage = new ExtensionSettingsStorage();
    const globalStateProvider = new ExtensionGlobalStateProvider();

    const sendMessageToPlayer = (message: any) => {
        window.postMessage(
            {
                sender: 'asbplayer-extension-to-player',
                message,
            },
            '*'
        );
    };

    // 1. Forward incoming runtime messages to the window (asbplayer-extension-to-player)
    const runtimeMessageListener = (request: any) => {
        if (request?.sender === 'asbplayer-extension-to-player') {
            window.postMessage(request, '*');
        }
    };
    browser.runtime.onMessage.addListener(runtimeMessageListener);

    // 2. Handle outgoing messages from ChromeExtension running in the window
    const windowMessageListener = (event: MessageEvent) => {
        void (async () => {
            if (event.source !== window || !event.data) {
                return;
            }

            const command = event.data;
            if (command.sender !== 'asbplayer' && command.sender !== 'asbplayerv2') {
                return;
            }

            const msg = command.message;
            if (!msg || !msg.command) {
                return;
            }

            try {
                await handlePlayerCommand(command, msg);
            } catch (error) {
                // A request the player waits on always gets an answer: the failure, not five seconds of nothing.
                console.error('[SidePanelBridge] Request failed', msg.command, error);
                if (typeof msg.messageId === 'string') {
                    sendMessageToPlayer({
                        messageId: msg.messageId,
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
            }
        })();
    };

    const handlePlayerCommand = async (command: any, msg: any) => {
        switch (msg.command) {
            case 'get-settings': {
                const getSettingsMessage = msg as GetSettingsMessage;
                sendMessageToPlayer({
                    response: await settingsStorage.get(getSettingsMessage.keysAndDefaults),
                    messageId: msg.messageId,
                });
                break;
            }
            case 'set-settings': {
                const setSettingsMessage = msg as SetSettingsMessage;
                await settingsStorage.set(setSettingsMessage.settings);
                sendMessageToPlayer({
                    messageId: msg.messageId,
                });
                break;
            }
            case 'get-active-profile': {
                sendMessageToPlayer({
                    response: await settingsStorage.activeProfile(),
                    messageId: msg.messageId,
                });
                break;
            }
            case 'set-active-profile': {
                const setActiveProfileMessage = msg as SetActiveProfileMessage;
                await settingsStorage.setActiveProfile(setActiveProfileMessage.name);
                sendMessageToPlayer({
                    messageId: msg.messageId,
                });
                break;
            }
            case 'get-profiles': {
                sendMessageToPlayer({
                    response: await settingsStorage.profiles(),
                    messageId: msg.messageId,
                });
                break;
            }
            case 'add-profile': {
                const addProfileMessage = msg as AddProfileMessage;
                await settingsStorage.addProfile(addProfileMessage.name);
                sendMessageToPlayer({
                    messageId: msg.messageId,
                });
                break;
            }
            case 'remove-profile': {
                const removeProfileMessage = msg as RemoveProfileMessage;
                await settingsStorage.removeProfile(removeProfileMessage.name);
                sendMessageToPlayer({
                    messageId: msg.messageId,
                });
                break;
            }
            case 'get-global-state': {
                const getGlobalStateMessage = msg as GetGlobalStateMessage;
                const { keys } = getGlobalStateMessage;
                sendMessageToPlayer({
                    response:
                        keys === undefined ? await globalStateProvider.getAll() : await globalStateProvider.get(keys),
                    messageId: msg.messageId,
                });
                break;
            }
            case 'set-global-state': {
                const setGlobalStateMessage = msg as SetGlobalStateMessage;
                await globalStateProvider.set(setGlobalStateMessage.state);
                sendMessageToPlayer({
                    messageId: msg.messageId,
                });
                break;
            }
            default: {
                if (msg.messageId) {
                    try {
                        const response = await browser.runtime.sendMessage(command);
                        sendMessageToPlayer({
                            response,
                            messageId: msg.messageId,
                        });
                    } catch (error) {
                        sendMessageToPlayer({
                            response: { error: error instanceof Error ? error.message : String(error) },
                            messageId: msg.messageId,
                        });
                    }
                } else {
                    void browser.runtime.sendMessage(command).catch(() => {});
                }
                break;
            }
        }
    };
    window.addEventListener('message', windowMessageListener);

    // 3. Immediately broadcast the extension version handshake to satisfy useChromeExtension
    const broadcastVersion = async () => {
        try {
            const manifest = browser.runtime.getManifest();

            const commandsPromise = browser.runtime
                .sendMessage({
                    sender: 'asbplayerv2',
                    message: { command: 'extension-commands' },
                })
                .catch(() => ({}));

            const pageConfigPromise = browser.runtime
                .sendMessage({
                    sender: 'asbplayerv2',
                    message: { command: 'page-config' },
                })
                .catch(() => undefined);

            const [extensionCommands, pageConfig] = await Promise.all([commandsPromise, pageConfigPromise]);

            const versionMessage: ExtensionVersionMessage = {
                command: 'version',
                version: manifest.version,
                extensionCommands,
                pageConfig,
            };

            sendMessageToPlayer(versionMessage);
        } catch (e) {
            console.error('[SidePanelBridge] Failed to broadcast version', e);
        }
    };

    void broadcastVersion();

    return () => {
        browser.runtime.onMessage.removeListener(runtimeMessageListener);
        window.removeEventListener('message', windowMessageListener);
    };
}
