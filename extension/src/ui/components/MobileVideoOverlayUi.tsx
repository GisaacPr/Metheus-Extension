import ThemeProvider from '@mui/material/styles/ThemeProvider';
import CssBaseline from '@mui/material/CssBaseline';
import { useMemo } from 'react';
import { useMobileVideoOverlayModel } from '../hooks/use-mobile-video-overlay-model';
import { useMobileVideoOverlayLocation } from '../hooks/use-mobile-video-overlay-location';
import { createTheme } from '@metheus/common/theme';
import type { PaletteMode } from '@mui/material/styles';
import { StyledEngineProvider } from '@mui/material/styles';

// The overlay controls were replaced by the smart pill; this frame now only paints the themed background.
const MobileVideoOverlayUi = () => {
    const location = useMobileVideoOverlayLocation();
    const model = useMobileVideoOverlayModel({ location });
    const theme = useMemo(() => createTheme((model?.themeType as PaletteMode) ?? 'dark'), [model?.themeType]);

    return (
        <StyledEngineProvider injectFirst>
            <ThemeProvider theme={theme}>
                <CssBaseline />
            </ThemeProvider>
        </StyledEngineProvider>
    );
};

export default MobileVideoOverlayUi;
