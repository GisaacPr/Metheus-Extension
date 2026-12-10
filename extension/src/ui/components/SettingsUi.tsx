import ThemeProvider from '@mui/material/styles/ThemeProvider';
import CssBaseline from '@mui/material/CssBaseline';
import { useSettings } from '../hooks/use-settings';
import { useMemo } from 'react';
import SettingsPage from './SettingsPage';
import { createTheme } from '@metheus/common/theme';
import { useLanguageDirection } from '../hooks/use-language-direction';
import { StyledEngineProvider } from '@mui/material/styles';

const inTutorial = new URLSearchParams(window.location.search).get('tutorial') === 'true';

const SettingsUi = () => {
    const { settings, onSettingsChanged, profileContext, settingsProvider } = useSettings();
    const direction = useLanguageDirection(settings?.language);
    const theme = useMemo(() => settings && createTheme(settings.themeType, direction), [settings, direction]);

    if (!settings || !theme) {
        return null;
    }

    return (
        <StyledEngineProvider injectFirst>
            <ThemeProvider theme={theme}>
                {/* Extension pages only (not page iframes): native scrollbars follow the theme. */}
                <CssBaseline enableColorScheme />
                <SettingsPage
                    settings={settings}
                    onSettingsChanged={onSettingsChanged}
                    inTutorial={inTutorial}
                    settingsProvider={settingsProvider}
                    {...profileContext}
                />
            </ThemeProvider>
        </StyledEngineProvider>
    );
};

export default SettingsUi;
