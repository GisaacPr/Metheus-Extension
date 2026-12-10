import { createRoot } from 'react-dom/client';
import { PopupUi } from '../components/PopupUi';
import { AsbplayerSettings } from '@metheus/common/settings';

interface PopupUiParameters {
    currentSettings: AsbplayerSettings;
    commands: any;
}

export async function renderPopupUi(element: Element, { currentSettings, commands }: PopupUiParameters) {
    createRoot(element).render(<PopupUi commands={commands} currentSettings={currentSettings} />);
}
