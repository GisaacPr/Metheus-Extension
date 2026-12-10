import type { Command, Message, RequestCopyHistoryMessage, RequestCopyHistoryResponse } from '@metheus/common';
import { IndexedDBCopyHistoryRepository } from '@metheus/common/copy-history';

export default class RequestCopyHistoryHandler {
    get sender() {
        return 'asbplayerv2';
    }

    get command() {
        return 'request-copy-history';
    }

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender, sendResponse: (r?: any) => void) {
        const message = command.message as RequestCopyHistoryMessage;
        new IndexedDBCopyHistoryRepository(message.count)
            .fetch(message.count)
            .then((copyHistoryItems) => {
                const response: RequestCopyHistoryResponse = {
                    copyHistoryItems,
                };
                sendResponse(response);
            })
            .catch((e) => {
                console.error('[request-copy-history] failed', e);
                sendResponse({ copyHistoryItems: [] } as RequestCopyHistoryResponse);
            });
        return true;
    }
}
