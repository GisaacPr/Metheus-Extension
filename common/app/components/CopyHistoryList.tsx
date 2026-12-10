import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeStyles } from '@mui/styles';
import { timeDurationDisplay } from '../services/util';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import ListItemSecondaryAction from '@mui/material/ListItemSecondaryAction';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Popover from '@mui/material/Popover';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import DeleteIcon from '@mui/icons-material/Delete';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import NoteAddIcon from '@mui/icons-material/NoteAdd';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import Tooltip from '../../components/Tooltip';
import Typography from '@mui/material/Typography';
import { type Theme } from '@mui/material';
import { CopyHistoryItem } from '../..';
import { AudioClip } from '../../audio-clip';
import { Image } from '../..';
import { miningPositionMs, sourceDisplayName } from '../../copy-history/copy-history-display';

interface CopyHistoryListProps {
    open: boolean;
    forceShowDownloadOptions?: boolean;
    items: CopyHistoryItem[];
    onClose: () => void;
    onDelete: (item: CopyHistoryItem) => void;
    onDeleteAll: () => void;
    onAnki?: (item: CopyHistoryItem) => void;
    onSelect?: (item: CopyHistoryItem) => void;
    onClipAudio: (item: CopyHistoryItem) => void;
    onDownloadImage: (item: CopyHistoryItem) => void;
    onDownloadSectionAsSrt?: (name: string, items: CopyHistoryItem[]) => void;
}

const useStyles = makeStyles<Theme>((theme) => ({
    listContainer: {
        display: 'flex',
        height: '100%',
        flexDirection: 'column',
        overflowY: 'auto',
        overflowX: 'hidden',
    },
    list: {
        flexGrow: 1,
    },
    clearButton: {
        margin: theme.spacing(2),
    },
    listItem: {
        '&:hover': {
            backgroundColor: theme.palette.action.hover,
        },
    },
    listItemGutters: {
        paddingLeft: 5,
        paddingRight: 5,
    },
    listItemIconRoot: {
        minWidth: 20,
    },
    emptyState: {
        display: 'flex',
        justifyContent: 'center',
        flexDirection: 'column',
        textAlign: 'center',
        height: '100%',
        padding: 15,
    },
    text: {
        flexGrow: 1,
    },
    word: {
        flexGrow: 1,
        fontWeight: 600,
    },
    emptyText: {
        flexGrow: 1,
        color: theme.palette.text.secondary,
    },
    timestamp: {
        paddingRight: 15,
        paddingLeft: 15,
        color: theme.palette.text.secondary,
    },
}));

const useAudioAvailability = (item: CopyHistoryItem) => {
    const [isAudioAvailable, setIsAudioAvailable] = useState<boolean>();

    useEffect(() => {
        const clip = AudioClip.fromCard(item, 0, 0, false);

        if (clip) {
            setIsAudioAvailable(clip.error === undefined);
        } else {
            setIsAudioAvailable(false);
        }
    }, [item]);

    return { isAudioAvailable };
};

const useImageAvailability = (item: CopyHistoryItem) => {
    const [isImageAvailable, setIsImageAvailable] = useState<boolean>();

    useEffect(() => {
        const image = Image.fromCard(item, 0, 0);

        if (image) {
            setIsImageAvailable(image.error === undefined);
        } else {
            setIsImageAvailable(false);
        }
    }, [item]);

    return { isImageAvailable };
};

interface MenuProps {
    open: boolean;
    item: CopyHistoryItem;
    anchorEl?: Element;
    forceShowDownloadOptions?: boolean;
    onClose: () => void;
    onSelect?: (item: CopyHistoryItem) => void;
    onClipAudio: (item: CopyHistoryItem) => void;
    onDownloadImage: (item: CopyHistoryItem) => void;
    onDelete: (item: CopyHistoryItem) => void;
}

function Menu({
    open,
    anchorEl,
    forceShowDownloadOptions,
    onClose,
    onSelect,
    onClipAudio,
    onDownloadImage,
    onDelete,
    item,
}: MenuProps) {
    const { t } = useTranslation();
    const handleCopy = useCallback(() => {
        navigator.clipboard.writeText(item!.subtitle.text);
        onClose();
    }, [item, onClose]);

    const handleJumpTo = useCallback(() => {
        if (onSelect === undefined) {
            return;
        }

        onSelect(item!);
        onClose();
    }, [item, onSelect, onClose]);

    const handleClipAudio = useCallback(() => {
        onClipAudio(item!);
        onClose();
    }, [item, onClipAudio, onClose]);

    const handleDownloadImage = useCallback(() => {
        onDownloadImage(item!);
        onClose();
    }, [item, onDownloadImage, onClose]);

    const handleDelete = useCallback(() => {
        onDelete(item!);
        onClose();
    }, [item, onDelete, onClose]);

    const { isImageAvailable } = useImageAvailability(item);
    const { isAudioAvailable } = useAudioAvailability(item);

    return (
        <Popover
            disableEnforceFocus={true}
            open={open}
            anchorEl={anchorEl}
            onClose={onClose}
            anchorOrigin={{
                vertical: 'center',
                horizontal: 'center',
            }}
            transformOrigin={{
                vertical: 'top',
                horizontal: 'right',
            }}
        >
            <List>
                <ListItem disablePadding onClick={handleCopy}>
                    <ListItemButton>
                        <ListItemText primaryTypographyProps={{ variant: 'body2' }} primary={t('action.copy')} />
                    </ListItemButton>
                </ListItem>
                {onSelect && (
                    <ListItem disablePadding onClick={handleJumpTo}>
                        <ListItemButton>
                            <ListItemText primaryTypographyProps={{ variant: 'body2' }} primary={t('action.jumpTo')} />
                        </ListItemButton>
                    </ListItem>
                )}
                {(isAudioAvailable || forceShowDownloadOptions) && (
                    <ListItem disablePadding onClick={handleClipAudio}>
                        <ListItemButton>
                            <ListItemText
                                primaryTypographyProps={{ variant: 'body2' }}
                                primary={t('action.downloadAudio')}
                            />
                        </ListItemButton>
                    </ListItem>
                )}
                {(isImageAvailable || forceShowDownloadOptions) && (
                    <ListItem disablePadding onClick={handleDownloadImage}>
                        <ListItemButton>
                            <ListItemText
                                primaryTypographyProps={{ variant: 'body2' }}
                                primary={t('action.downloadImage')}
                            />
                        </ListItemButton>
                    </ListItem>
                )}
                <ListItem disablePadding onClick={handleDelete}>
                    <ListItemButton>
                        <ListItemText primaryTypographyProps={{ variant: 'body2' }} primary={t('action.delete')} />
                    </ListItemButton>
                </ListItem>
            </List>
        </Popover>
    );
}

export default function CopyHistoryList({
    open,
    items,
    forceShowDownloadOptions,
    onSelect,
    onClipAudio,
    onDownloadImage,
    onDelete,
    onDeleteAll,
    onDownloadSectionAsSrt,
    onAnki,
}: CopyHistoryListProps) {
    const classes = useStyles();
    const scrollToBottomRefCallback = useCallback((element: HTMLElement | null) => {
        if (element) {
            element.scrollIntoView();
        }
    }, []);
    const [menuItem, setMenuItem] = useState<CopyHistoryItem>();
    const [menuOpen, setMenuOpen] = useState<boolean>(false);
    const [menuAnchorEl, setMenuAnchorEl] = useState<Element>();
    const [confirmDeleteAllOpen, setConfirmDeleteAllOpen] = useState(false);
    const { t } = useTranslation();

    const handleMenu = useCallback((e: React.MouseEvent, item: CopyHistoryItem) => {
        setMenuItem(item);
        setMenuOpen(true);
        setMenuAnchorEl(e.currentTarget);
    }, []);

    const handleMenuClosed = useCallback(() => {
        setMenuItem(undefined);
        setMenuOpen(false);
        setMenuAnchorEl(undefined);
    }, []);

    const handleDelete = useCallback(
        (item: CopyHistoryItem) => {
            onDelete(item);
        },
        [onDelete]
    );

    let content;

    if (items.length > 0) {
        const elements: React.JSX.Element[] = [];
        let lastSeenItemName: string | null = null;
        let i = 0;
        const itemNameCounters: { [name: string]: number } = {};
        let itemsBySection: { [key: string]: CopyHistoryItem[] } = {};
        let currentKey: string | undefined;

        for (const item of items) {
            // The video's name, not the subtitle file's ("Title - English.ytsrv3") or a raw link.
            const sourceName = sourceDisplayName(item);

            if (lastSeenItemName === null || lastSeenItemName !== sourceName) {
                if (sourceName in itemNameCounters) {
                    itemNameCounters[sourceName]++;
                } else {
                    itemNameCounters[sourceName] = 0;
                }

                const key = sourceName + '-' + itemNameCounters[sourceName];
                itemsBySection[key] = [];
                lastSeenItemName = sourceName;
                currentKey = key;

                if (sourceName !== '') {
                    elements.push(
                        <ListItem key={key}>
                            <Typography color="textSecondary">{sourceName}</Typography>
                            {onDownloadSectionAsSrt && (
                                <ListItemSecondaryAction>
                                    <Tooltip title={t('copyHistory.downloadMinedSubsAsSrt')!}>
                                        <IconButton
                                            onClick={() => onDownloadSectionAsSrt?.(sourceName, itemsBySection[key])}
                                            edge="end"
                                        >
                                            <SaveAltIcon />
                                        </IconButton>
                                    </Tooltip>
                                </ListItemSecondaryAction>
                            )}
                        </ListItem>
                    );
                }
            }

            itemsBySection[currentKey!].push(item);
            const ref = i === items.length - 1 ? scrollToBottomRefCallback : null;

            // A word card shows the word (the sentence it came from goes under it), not the sentence alone.
            const word = item.word?.trim() ?? '';
            const sentence = item.subtitle.text;
            const headline = word !== '' ? word : sentence;
            const context =
                word !== '' && sentence.trim() !== '' && sentence.trim().toLowerCase() !== word.toLowerCase()
                    ? sentence
                    : undefined;
            const position = miningPositionMs(item);

            elements.push(
                <ListItem
                    ref={ref}
                    key={item.id}
                    className={classes.listItem}
                    classes={{ gutters: classes.listItemGutters }}
                >
                    {onAnki && (
                        <ListItemIcon classes={{ root: classes.listItemIconRoot }}>
                            <Tooltip title={t('copyHistory.exportToAnki')!}>
                                <IconButton onClick={() => onAnki(item)}>
                                    <NoteAddIcon fontSize="small" />
                                </IconButton>
                            </Tooltip>
                        </ListItemIcon>
                    )}
                    <ListItemIcon classes={{ root: classes.listItemIconRoot }}>
                        <IconButton onClick={(e) => handleMenu(e, item)}>
                            <MoreVertIcon fontSize="small" />
                        </IconButton>
                    </ListItemIcon>
                    <ListItemText
                        primary={
                            <Grid wrap="nowrap" container>
                                <Grid
                                    item
                                    className={
                                        headline === '' ? classes.emptyText : word !== '' ? classes.word : classes.text
                                    }
                                >
                                    {headline === '' ? t('copyHistory.blank') : headline}
                                </Grid>
                                {position !== undefined && (
                                    <Grid item className={classes.timestamp}>
                                        {timeDurationDisplay(position, position, false)}
                                    </Grid>
                                )}
                            </Grid>
                        }
                        secondary={context}
                    />
                </ListItem>
            );

            ++i;
        }

        content = (
            <Paper className={classes.listContainer}>
                <List className={classes.list}>{elements}</List>
                <Button
                    variant="contained"
                    color="primary"
                    className={classes.clearButton}
                    startIcon={<DeleteIcon />}
                    onClick={() => setConfirmDeleteAllOpen(true)}
                >
                    {t('copyHistory.deleteAll')}
                </Button>
                <Dialog open={confirmDeleteAllOpen} onClose={() => setConfirmDeleteAllOpen(false)}>
                    <DialogTitle>{t('copyHistory.confirmDeleteAllTitle', 'Delete the whole history?')}</DialogTitle>
                    <DialogContent>
                        <DialogContentText>
                            {t(
                                'copyHistory.confirmDeleteAllBody',
                                'All mined cards listed here will be removed from this history. This cannot be undone.'
                            )}
                        </DialogContentText>
                    </DialogContent>
                    <DialogActions>
                        <Button onClick={() => setConfirmDeleteAllOpen(false)}>{t('action.cancel', 'Cancel')}</Button>
                        <Button
                            color="error"
                            onClick={() => {
                                setConfirmDeleteAllOpen(false);
                                onDeleteAll();
                            }}
                        >
                            {t('copyHistory.deleteAll')}
                        </Button>
                    </DialogActions>
                </Dialog>
            </Paper>
        );
    } else {
        content = (
            <Paper className={classes.emptyState}>
                <Typography variant="h6">{t('copyHistory.miningHistoryEmpty')}</Typography>
            </Paper>
        );
    }

    return (
        <>
            {content}
            {menuItem && (
                <Menu
                    open={open && menuOpen}
                    forceShowDownloadOptions={forceShowDownloadOptions}
                    anchorEl={menuAnchorEl}
                    item={menuItem}
                    onClose={handleMenuClosed}
                    onSelect={onSelect}
                    onClipAudio={onClipAudio}
                    onDownloadImage={onDownloadImage}
                    onDelete={handleDelete}
                />
            )}
        </>
    );
}
