import { setupSidePanelBridge } from './sidepanel-bridge';
import { renderSidePanelUi } from '@/ui/side-panel';

setupSidePanelBridge();

window.addEventListener('load', () => {
    const root = document.getElementById('root')!;
    renderSidePanelUi(root);
});
