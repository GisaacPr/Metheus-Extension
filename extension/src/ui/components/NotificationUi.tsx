import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Bridge from '../bridge';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '@mui/material/Button';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import CssBaseline from '@mui/material/CssBaseline';
import { PaletteMode } from '@mui/material/styles';
import { Message, UpdateStateMessage } from '@metheus/common';
import { createTheme } from '@metheus/common/theme';

interface Props {
    bridge: Bridge;
}

const NotificationUi = ({ bridge }: Props) => {
    const { t } = useTranslation();
    const handleClose = useCallback(() => {
        bridge.sendMessageFromServer({
            command: 'close',
        });
    }, [bridge]);
    const [title, setTitle] = useState<string>();
    const [message, setMessage] = useState<string>();

    useEffect(() => {
        bridge.addClientMessageListener((message: Message) => {
            if (message.command !== 'updateState') {
                return;
            }

            const state = (message as UpdateStateMessage).state;

            if (state.themeType !== undefined) {
                setThemeType(state.themeType);
            }

            if (state.titleLocKey !== undefined) {
                setTitle(state.titleLocKey === '' ? '' : (t(state.titleLocKey) ?? ''));
            }

            if (state.messageLocKey !== undefined) {
                setMessage(state.messageLocKey === '' ? '' : (t(state.messageLocKey) ?? ''));
            }
        });
    }, [bridge, t]);
    const [themeType, setThemeType] = useState<PaletteMode>('dark');
    const theme = useMemo(() => createTheme(themeType), [themeType]);

    return (
        <ThemeProvider theme={theme}>
            <CssBaseline />
            {message && title && (
                <Dialog open={true} disableEnforceFocus fullWidth maxWidth="sm" onClose={handleClose}>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogContent>{message}</DialogContent>
                    <DialogActions>
                        <Button onClick={handleClose}>{t('action.ok')}</Button>
                    </DialogActions>
                </Dialog>
            )}
        </ThemeProvider>
    );
};

export default NotificationUi;
