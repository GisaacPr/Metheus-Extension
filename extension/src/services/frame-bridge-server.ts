import { v4 as uuidv4 } from 'uuid';
import Bridge from '../ui/bridge';
import { Message } from '@metheus/common';
import { frameMessageTargetOrigin } from './frame-message-origin';

export default class FrameBridgeServer {
    private readonly _bridge: Bridge;
    private _frameId?: string;
    private _windowMessageListener?: (event: MessageEvent) => void;
    private _unbindServerListener?: () => void;

    constructor(bridge: Bridge) {
        this._bridge = bridge;
    }

    bind() {
        this.unbind();
        this._frameId = uuidv4();
        this._windowMessageListener = (event) => {
            const data = event.data;
            if (
                !data ||
                typeof data !== 'object' ||
                data.sender !== 'asbplayer-video' ||
                !data.message ||
                data.message.frameId !== this._frameId
            ) {
                return;
            }

            if (event.source !== window.parent) {
                return;
            }

            switch (data.message.command) {
                case 'sendClientMessage':
                    this._bridge.sendMessageFromClient(data.message.message);
                    break;
            }
        };
        this._unbindServerListener = this._bridge.addServerMessageListener((message: Message) => {
            this._postMessage({
                command: 'onServerMessage',
                message: message,
            });
        });
        window.addEventListener('message', this._windowMessageListener);
        this._postMessage({
            command: 'ready',
            frameId: this._frameId,
        });
    }

    _postMessage(message: any) {
        window.parent.postMessage(
            {
                sender: 'asbplayer-frame',
                message: message,
            },
            frameMessageTargetOrigin()
        );
    }

    unbind() {
        if (this._windowMessageListener) {
            window.removeEventListener('message', this._windowMessageListener);
            this._windowMessageListener = undefined;
        }

        this._unbindServerListener?.();
        this._unbindServerListener = undefined;
    }
}
