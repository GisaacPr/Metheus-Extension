import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SidePanel from './SidePanel';
import { createTheme } from '@metheus/common/theme';
import { useLanguageDirection } from '../hooks/use-language-direction';
import { AsbplayerSettings, SettingsProvider } from '@metheus/common/settings';
import { ExtensionSettingsStorage } from '../../services/extension-settings-storage';
import { ExtensionMessage, useChromeExtension } from '@metheus/common/app';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import CssBaseline from '@mui/material/CssBaseline';
import Paper from '@mui/material/Paper';
import { StyledEngineProvider } from '@mui/material/styles';

const settingsProvider = new SettingsProvider(new ExtensionSettingsStorage());

const SidePanelUi = () => {
    const [settings, setSettings] = useState<AsbplayerSettings>();
    const extension = useChromeExtension({ component: 'sidePanel' });
    const direction = useLanguageDirection(settings?.language);
    const theme = useMemo(() => settings && createTheme(settings.themeType, direction), [settings, direction]);

    // Writes of this panel still on their way to storage. A read that started before one of them, or that ends
    // while one is pending, holds older values than the screen and is dropped: the write's own echo reads again.
    const pendingWrites = useRef(0);
    const writesStarted = useRef(0);

    const refreshSettings = useCallback(() => {
        const startedBefore = writesStarted.current;
        settingsProvider.getAll().then((current) => {
            if (pendingWrites.current === 0 && writesStarted.current === startedBefore) {
                setSettings(current);
            }
        });
    }, []);

    useEffect(() => {
        refreshSettings();
    }, [refreshSettings]);

    useEffect(() => {
        return extension.subscribe((message: ExtensionMessage) => {
            if (message.data.command === 'settings-updated') {
                refreshSettings();
            }
        });
    }, [extension, refreshSettings]);

    const handleSettingsChanged = useCallback(
        async (newSettings: Partial<AsbplayerSettings>) => {
            // On screen at once, as in the popup and the options page. Waiting for storage left the text fields
            // (dictionary shortcut, deck ID) showing the old value for a moment: the caret jumped to the end and a
            // key typed meanwhile was lost.
            setSettings((current) => current && { ...current, ...newSettings });
            pendingWrites.current++;
            writesStarted.current++;

            try {
                await settingsProvider.set(newSettings);
            } catch (e) {
                // Not saved: the read below puts the stored values back on screen.
                console.error('[SidePanel] Could not save settings', e);
            } finally {
                pendingWrites.current--;
            }

            // CRITICAL: Broadcast to video page so subtitles update in real-time
            browser.runtime.sendMessage({
                sender: 'asbplayer-settings',
                message: { command: 'settings-updated' },
            });
            refreshSettings();
        },
        [refreshSettings]
    );

    if (!settings || theme === undefined) {
        return null;
    }

    return (
        <StyledEngineProvider injectFirst>
            <ThemeProvider theme={theme}>
                {/* Extension pages only (not page iframes): native scrollbars follow the theme. */}
                <CssBaseline enableColorScheme />
                <Paper square style={{ width: '100%', height: '100%' }}>
                    <SidePanel settings={settings} extension={extension} onSettingsChanged={handleSettingsChanged} />
                </Paper>
            </ThemeProvider>
        </StyledEngineProvider>
    );
};

export default SidePanelUi;
