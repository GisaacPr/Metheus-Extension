import { CardPublisher } from '../../services/card-publisher';

export default class BulkExportCancellationHandler {
    readonly sender = 'asbplayerv2';
    readonly command = 'bulk-export-cancelled';

    constructor(private readonly _cardPublisher: CardPublisher) {}

    handle(request: any, sender: any, sendResponse: any): boolean {
        // El mensaje lo envía el content script del video: su pestaña identifica la exportación.
        const tabId = sender?.tab?.id;
        if (typeof tabId === 'number') {
            this._cardPublisher.markBulkExportCancelled(tabId);
        }
        return false;
    }
}
