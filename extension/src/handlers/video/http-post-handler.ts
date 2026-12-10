import { Command, HttpPostMessage, Message } from '@metheus/common';
import { SettingsProvider } from '@metheus/common/settings';

const allowedKeys = ['version', 'action', 'params', 'text', 'scanLength', 'term'];
const allowedActions = [
    'areSuspended',
    'guiAddCards',
    'deckNames',
    'modelNames',
    'modelFieldNames',
    'findCards',
    'findNotes',
    'getIntervals',
    'guiBrowse',
    'requestPermission',
    'cardsInfo',
    'notesInfo',
    'updateNoteFields',
    'addNote',
    'storeMediaFile',
    'version',
    'addTags',
];

export default class HttpPostHandler {
    private readonly _settings?: SettingsProvider;

    constructor(settings?: SettingsProvider) {
        this._settings = settings;
    }

    get sender() {
        return ['asbplayer-video', 'asbplayer-video-tab', 'asbplayer-popup'];
    }

    get command() {
        return 'http-post';
    }

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender, sendResponse: (response?: any) => void) {
        const message = command.message as HttpPostMessage;

        if (!this._validateBody(message.body)) {
            sendResponse({ error: 'Invalid request' });
            return;
        }

        this._isAllowedTarget(message.url, sender)
            .then((allowed) => {
                if (!allowed) {
                    sendResponse({ error: 'Invalid request' });
                    return;
                }
                return fetch(message.url, {
                    method: 'POST',
                    body: JSON.stringify(message.body),
                })
                    .then((response) => response.json())
                    .then((json) => sendResponse(json));
            })
            .catch((e) => sendResponse({ error: e.message }));

        return true;
    }

    /**
     * S-007: este handler hace fetch desde el fondo de la extension, que tiene permisos sobre
     * localhost y otros hosts. Las paginas de la extension (popup, ajustes: `sender.tab` vacio)
     * pueden probar cualquier URL de AnkiConnect, incluida una que el usuario aun no guardo. Un
     * content script (corre dentro de paginas ajenas) solo puede pegarle a la URL de AnkiConnect
     * guardada en los ajustes y por http(s).
     */
    private async _isAllowedTarget(url: unknown, sender: Browser.runtime.MessageSender): Promise<boolean> {
        if (typeof url !== 'string') return false;
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        if (!sender.tab) return true;
        if (!this._settings) return false;
        const configured = await this._settings.getSingle('ankiConnectUrl');
        try {
            return new URL(configured).href === parsed.href;
        } catch {
            return false;
        }
    }

    private _validateBody(body: any) {
        if (body === null) return true;

        const bodyKeys = Object.keys(body);

        for (const k of bodyKeys) {
            if (!allowedKeys.includes(k)) {
                return false;
            }
        }

        const version = body['version'];

        if (version !== undefined && typeof version !== 'number') {
            return false;
        }

        const action = body['action'];

        if (action !== undefined && !allowedActions.includes(action)) {
            return false;
        }

        return true;
    }
}
