import { Command, Message, OpenAsbplayerSettingsMessage } from '@metheus/common';

/**
 * S-021: este comando llega desde content scripts, y las UI de video (iframes `about:blank` del
 * mismo origen que la pagina) pueden ser escritas por la pagina. Sin tope, una pagina podia abrir
 * o enfocar la pestana de ajustes en bucle. Desde una pestana: como mucho una vez cada 3 s.
 */
const OPEN_SETTINGS_MIN_INTERVAL_MS = 3000;

export default class OpenAsbplayerSettingsHandler {
    private readonly _lastOpenByTab = new Map<number, number>();
    private readonly _now: () => number;

    constructor(now: () => number = Date.now) {
        this._now = now;
    }

    get sender() {
        return ['asbplayer-video', 'asbplayer-video-tab'];
    }

    get command() {
        return 'open-asbplayer-settings';
    }

    async handle(command: Command<Message>, sender: Browser.runtime.MessageSender) {
        const tabId = sender?.tab?.id;
        if (tabId !== undefined) {
            const now = this._now();
            const last = this._lastOpenByTab.get(tabId);
            if (last !== undefined && now - last < OPEN_SETTINGS_MIN_INTERVAL_MS) {
                return;
            }
            this._lastOpenByTab.set(tabId, now);
            if (this._lastOpenByTab.size > 200) {
                const oldest = this._lastOpenByTab.keys().next().value;
                if (oldest !== undefined) this._lastOpenByTab.delete(oldest);
            }
        }

        const tutorial = (command.message as OpenAsbplayerSettingsMessage).tutorial;

        if (tutorial) {
            browser.tabs.create({ active: true, url: browser.runtime.getURL('/options.html?tutorial=true') });
        } else {
            browser.runtime.openOptionsPage();
        }
    }
}
