import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import CssBaseline from '@mui/material/CssBaseline';
import CloseIcon from '@mui/icons-material/Close';
import SettingsIcon from '@mui/icons-material/Settings';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import Bridge from '../bridge';
import {
    Message,
    UpdateStateMessage,
    VideoSelectModeCancelMessage,
    VideoSelectModeConfirmMessage,
} from '@metheus/common';
import { createTheme } from '@metheus/common/theme';
import { PaletteMode } from '@mui/material/styles';

interface Props {
    bridge: Bridge;
}

export interface VideoElement {
    // Stable, never empty identifier of the video in the list (its src can be '' with <source> children).
    id: string;
    src: string;
    imageDataUrl: string;
}

export default function VideoSelectUi({ bridge }: Props) {
    const [open, setOpen] = useState<boolean>(false);
    const [themeType, setThemeType] = useState<string>('dark');
    const [videoElements, setVideoElements] = useState<VideoElement[]>([]);
    const [selectedVideoElementId, setSelectedVideoElementId] = useState<string>('');
    const [openedFromMiningCommand, setOpenedFromMiningCommand] = useState<boolean>(false);
    const { t } = useTranslation();

    const theme = useMemo(() => createTheme(themeType as PaletteMode), [themeType]);

    useEffect(() => {
        return bridge.addClientMessageListener((message: Message) => {
            if (message.command !== 'updateState') {
                return;
            }

            const state = (message as UpdateStateMessage).state;

            if (state.open !== undefined) {
                setOpen(state.open);
            }

            if (state.themeType !== undefined) {
                setThemeType(state.themeType);
            }

            if (state.videoElements !== undefined) {
                setVideoElements(state.videoElements);
                setSelectedVideoElementId('');
            }

            if (state.openedFromMiningCommand !== undefined) {
                setOpenedFromMiningCommand(state.openedFromMiningCommand);
            }
        });
    }, [bridge]);

    const handleConfirm = useCallback(() => {
        const message: VideoSelectModeConfirmMessage = {
            command: 'confirm',
            selectedVideoElementId,
        };

        bridge.sendMessageFromServer(message);
        setOpen(false);
    }, [bridge, selectedVideoElementId]);

    const handleOpenSettings = useCallback(() => {
        bridge.sendMessageFromServer({ command: 'openSettings' });
    }, [bridge]);
    const handleCancel = useCallback(() => {
        const message: VideoSelectModeCancelMessage = {
            command: 'cancel',
        };
        bridge.sendMessageFromServer(message);
    }, [bridge]);

    return (
        <ThemeProvider theme={theme}>
            <CssBaseline />
            {/* Escape or a click outside the dialog cancels, like its close button: nothing else could dismiss it. */}
            <Dialog open={open} fullWidth maxWidth="sm" onClose={handleCancel}>
                {videoElements.length > 0 && (
                    <>
                        <Toolbar>
                            <Typography variant="h6" style={{ flexGrow: 1 }}>
                                {t('extension.videoSelect.multipleVideoElements')}
                            </Typography>
                            <IconButton edge="end" onClick={() => handleOpenSettings()} aria-label={t('bar.settings')}>
                                <SettingsIcon />
                            </IconButton>
                            <IconButton
                                edge="end"
                                onClick={() => handleCancel()}
                                aria-label={t('dictionaryPopup.close')}
                            >
                                <CloseIcon />
                            </IconButton>
                        </Toolbar>
                        <DialogContent>
                            {openedFromMiningCommand ? (
                                <DialogContentText>{t('extension.videoSelect.syncBeforeMine')}</DialogContentText>
                            ) : (
                                <DialogContentText>{t('extension.videoSelect.selectVideo')}</DialogContentText>
                            )}
                            <Grid container direction="column" spacing={2}>
                                <Grid item style={{ maxWidth: '100%' }}>
                                    <TextField
                                        select
                                        fullWidth
                                        color="primary"
                                        variant="filled"
                                        label={t('extension.videoSelect.videoElement')}
                                        value={selectedVideoElementId}
                                        onChange={(e) => setSelectedVideoElementId(e.target.value)}
                                    >
                                        {videoElements.map((v) => (
                                            <MenuItem value={v.id} key={v.id}>
                                                <img style={{ maxWidth: 20, marginRight: 12 }} src={v.imageDataUrl} />
                                                {v.src ||
                                                    `${t('extension.videoSelect.videoElement')} ${Number(v.id) + 1}`}
                                            </MenuItem>
                                        ))}
                                    </TextField>
                                </Grid>
                                <Grid item style={{ maxWidth: '100%' }}>
                                    {selectedVideoElementId !== '' && (
                                        <img
                                            style={{ width: '100%' }}
                                            src={
                                                videoElements.find((v) => v.id === selectedVideoElementId)?.imageDataUrl
                                            }
                                        />
                                    )}
                                </Grid>
                            </Grid>
                        </DialogContent>
                        <DialogActions>
                            {/* With no video chosen, OK used to close the dialog and do nothing. */}
                            <Button onClick={handleConfirm} disabled={selectedVideoElementId === ''}>
                                {t('action.ok')}
                            </Button>
                        </DialogActions>
                    </>
                )}
                {videoElements.length === 0 && (
                    <>
                        <Toolbar>
                            <Typography variant="h6" style={{ flexGrow: 1 }}>
                                {t('info.errorNoMessage')}
                            </Typography>
                            <IconButton
                                edge="end"
                                onClick={() => handleCancel()}
                                aria-label={t('dictionaryPopup.close')}
                            >
                                <CloseIcon />
                            </IconButton>
                        </Toolbar>
                        <DialogContent>
                            <DialogContentText>{t('landing.noVideoElementsDetected')}</DialogContentText>
                        </DialogContent>
                        <DialogActions>
                            <Button onClick={handleCancel}>{t('action.ok')}</Button>
                        </DialogActions>
                    </>
                )}
            </Dialog>
        </ThemeProvider>
    );
}
