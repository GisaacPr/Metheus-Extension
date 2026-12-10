import { Command, Message } from '@metheus/common';
import { captureVisibleTab } from '../../services/capture-visible-tab';

export default class CaptureVisibleTabHandler {
    get sender() {
        return 'asbplayer-foreground';
    }

    get command() {
        return 'capture-visible-tab';
    }

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender, sendResponse: (response?: any) => void) {
        if (sender.tab === undefined || sender.tab.id === undefined) {
            return;
        }

        // Always answer: a refused capture (no <all_urls> or activeTab, capture rate limit) left the asker waiting
        // forever, with the elements it hid for the screenshot still hidden.
        captureVisibleTab(sender.tab.id).then(
            (dataUrl) => sendResponse(dataUrl),
            (e) => {
                console.warn('[capture-visible-tab] failed', e);
                sendResponse(undefined);
            }
        );

        return true;
    }
}
