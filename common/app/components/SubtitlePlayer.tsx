import React, { ForwardedRef, useCallback, useEffect, useState, useRef, createRef, RefObject, ReactNode } from 'react';
import { makeStyles } from '@mui/styles';
import { type Theme } from '@mui/material';
import { keysAreEqual } from '../services/util';
import { useResize } from '../hooks/use-resize';
import { ScreenLocation, useDragging } from '../hooks/use-dragging';
import { useTranslation } from 'react-i18next';
import {
    PostMineAction,
    SubtitleModel,
    SubtitleHtml,
    AutoPauseContext,
    CopySubtitleWithAdditionalFieldsMessage,
    CardTextFieldValues,
    RichSubtitleModel,
} from '@metheus/common';
import { AsbplayerSettings } from '@metheus/common/settings';
import {
    surroundingSubtitles,
    mockSurroundingSubtitles,
    surroundingSubtitlesAroundInterval,
    extractText,
} from '@metheus/common/util';
import { SubtitleCollection } from '@metheus/common/subtitle-collection';

import { KeyBinder } from '@metheus/common/key-binder';
import SubtitleTextImage from '@metheus/common/components/SubtitleTextImage';
import Paper from '@mui/material/Paper';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableRow, { TableRowProps } from '@mui/material/TableRow';
import Tooltip from '../../components/Tooltip';
import Typography from '@mui/material/Typography';
import Clock from '../services/clock';
import { useAppBarHeight } from '../hooks/use-app-bar-height';
import { isMobile } from 'react-device-detect';
import { sanitizeSubtitleHtml } from '../../util/sanitize-subtitle-html';
import ChromeExtension, { ExtensionMessage } from '../services/chrome-extension';

let lastKnownWidth: number | undefined;
export const minSubtitlePlayerWidth = 200;
const calculateInitialWidth = () => lastKnownWidth ?? Math.max(350, 0.25 * window.innerWidth);

const lineIntersects = (a1: number, b1: number, a2: number, b2: number) => {
    if (a1 === a2 || b1 === b2) {
        return true;
    }

    if (a1 < a2) {
        return b1 >= a2;
    }

    return b2 >= a1;
};

const intersects = (
    startLocation: ScreenLocation,
    endLocation: ScreenLocation,
    tableRow: React.RefObject<HTMLElement | null>
) => {
    const element = tableRow.current;

    if (!element) {
        return false;
    }

    const selectionRect = {
        x: Math.min(startLocation.clientX, endLocation.clientX),
        y: Math.min(startLocation.clientY, endLocation.clientY),
        width: Math.abs(startLocation.clientX - endLocation.clientX),
        height: Math.abs(startLocation.clientY - endLocation.clientY),
    };
    const elementRect = element.getBoundingClientRect();
    return (
        lineIntersects(
            selectionRect.x,
            selectionRect.x + selectionRect.width,
            elementRect.x,
            elementRect.x + elementRect.width
        ) &&
        lineIntersects(
            selectionRect.y,
            selectionRect.y + selectionRect.height,
            elementRect.y,
            elementRect.y + elementRect.height
        )
    );
};

interface StylesProps {
    resizable: boolean;
    appBarHidden: boolean;
    appBarHeight: number;
}

const useSubtitlePlayerStyles = makeStyles<Theme, StylesProps, string>((theme) => ({
    container: {
        height: ({ appBarHidden, appBarHeight }) => (appBarHidden ? '100vh' : `calc(100vh - ${appBarHeight}px)`),
        position: 'relative',
        overflowX: 'hidden',
        overflowY: 'auto',
        scrollBehavior: 'smooth', // Buttery smooth scrolling
        backgroundColor: theme.palette.background.default,
        width: ({ resizable }) => (resizable ? 'auto' : '100%'),
        '&:focus': {
            outline: 'none',
        },
    },
    table: {
        backgroundColor: theme.palette.background.default,
        marginBottom: 75, // so the last row doesn't collide with controls
    },
    unselectableTable: {
        userSelect: 'none',
    },
    noSubtitles: {
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 15,
        textAlign: 'center',
    },
}));

const useSubtitleRowStyles = makeStyles<Theme>((theme) => ({
    subtitleRow: {
        '&:hover': {
            backgroundColor: theme.palette.action.hover,
        },
        minWidth: 250,
        // Smooth transition for highlight changes
        '& > td': {
            transition: 'background-color 0s ease-out, border-color 0s ease-out',
        },

        // The current subtitle is marked by imperatively toggling `Mui-selected`.
        // MUI applies a default selected background via `.Mui-selected` on TableRow.
        // We override it here to ensure **NO filled background**, only an outline.
        '&.Mui-selected': {
            backgroundColor: 'transparent !important',
        },
        '&.Mui-selected:hover': {
            backgroundColor: 'transparent !important',
        },

        // Outline: apply borders to the row cells.
        '&.Mui-selected > td': {
            backgroundColor: 'rgba(26, 178, 216, 0.15) !important',
            borderTop: 'none !important',
            borderBottom: 'none !important',
            borderLeft: 'none !important',
            borderRight: 'none !important',
            // Ensure no box-shadow or outline interferes
            boxShadow: 'none !important',
            outline: 'none !important',
        },
    },

    // NOTE: Keep these classes for selection-range UI, but do not fill background.
    selectedSubtitleRow: {
        minWidth: 250,
        '& td': {
            borderTop: `2px solid rgba(6, 182, 212, 0.45)`,
            borderBottom: `2px solid rgba(6, 182, 212, 0.45)`,
            borderLeft: 'none',
            borderRight: 'none',
        },
        backgroundColor: 'transparent',
        animation: 'none',
    },
    '@keyframes select-subtitle-row': {
        '100%': {
            backgroundColor: 'transparent',
        },
    },

    unselectedSubtitleRow: {
        minWidth: 250,
        animation: 'none',
    },
    '@keyframes unselect-subtitle-row': {
        '100%': {
            filter: 'none',
            backgroundColor: 'transparent',
        },
    },
    subtitle: {
        fontSize: 24,
        paddingRight: 0,
        width: '100%',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
        '& rt': {
            fontSize: '0.5em',
            lineHeight: 1,
        },
    },
    secondarySubtitle: {
        fontSize: 16,
        color: '#aaaaaa',
        paddingRight: 0,
        width: '100%',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
        fontStyle: 'italic',
        '& ruby': {
            rubyPosition: 'over',
        },
        '& rt': {
            fontSize: '0.5em',
            lineHeight: 1,
        },
    },
    compressedSubtitle: {
        fontSize: 24,
        paddingRight: 0,
        width: '100%',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
        '& ruby': {
            rubyPosition: 'over',
        },
        '& rt': {
            fontSize: '0.5em',
            lineHeight: 1,
        },
    },
    disabledSubtitle: {
        color: 'transparent',
        backgroundColor: theme.palette.action.disabledBackground,
        borderRadius: 5,
    },
    unselectableSubtitle: {
        userSelect: 'none',
    },
    timestamp: {
        fontSize: 14,
        color: '#aaaaaa',
        textAlign: 'right',
        paddingRight: 15,
        paddingLeft: 5,
        userSelect: 'none',
    },
    copyButton: {
        textAlign: 'right',
        padding: 0,
    },
}));

export interface DisplaySubtitleModel extends RichSubtitleModel {
    displayTime: string;
}

enum SelectionState {
    insideSelection = 1,
    outsideSelection = 2,
}

interface SubtitleRowProps extends TableRowProps {
    index: number;
    compressed: boolean;
    selectionState?: SelectionState;
    disabled: boolean;
    subtitle: DisplaySubtitleModel;
    showCopyButton: boolean;
    subtitleRef: RefObject<HTMLTableRowElement | null>;
    onClickSubtitle: (index: number) => void;
    onCopySubtitle: (event: React.MouseEvent<HTMLButtonElement, MouseEvent>, index: number) => void;
    subtitleHtml: SubtitleHtml;
    subtitleSize?: number;
}

const SubtitleRow = React.memo(function SubtitleRow({
    index,
    selectionState,
    subtitleRef,
    onClickSubtitle,
    onCopySubtitle,
    compressed,
    disabled,
    subtitle,
    showCopyButton,
    subtitleHtml,
    subtitleSize,
}: SubtitleRowProps) {
    const classes = useSubtitleRowStyles();
    const textRef = useRef<HTMLSpanElement>(null);
    const [textSelected, setTextSelected] = useState<boolean>(false);
    let className: string;

    if (subtitle.track && subtitle.track > 0) {
        className = classes.secondarySubtitle;
    } else {
        className = compressed ? classes.compressedSubtitle : classes.subtitle;
    }

    const disabledClassName = disabled ? classes.disabledSubtitle : '';
    const { t } = useTranslation();

    if (subtitle.start < 0 || subtitle.end < 0) {
        return null;
    }

    function handleMouseUp() {
        const selection = document.getSelection();
        const selected =
            selection?.type === 'Range' && textRef.current?.isSameNode(selection.anchorNode?.parentNode ?? null);
        setTextSelected(selected ?? false);
    }

    const customFontSize = subtitleSize ? Math.max(13, Math.round(subtitleSize * 0.5)) : 18;
    const fontStyle = { fontSize: `${customFontSize}px` };

    const content = subtitle.textImage ? (
        <SubtitleTextImage availableWidth={window.screen.availWidth / 2} subtitle={subtitle} scale={1} />
    ) : (
        // Plain text is rendered as a text node, so escaped entities can never become markup.
        // Rich text goes through the allowlist sanitizer.
        <span
            ref={textRef}
            className={disabledClassName}
            {...(subtitle.richText === undefined && subtitleHtml === SubtitleHtml.remove
                ? { children: subtitle.text }
                : { dangerouslySetInnerHTML: { __html: sanitizeSubtitleHtml(subtitle.richText ?? subtitle.text) } })}
        />
    );

    let rowClassName: string;

    if (selectionState === undefined) {
        rowClassName = classes.subtitleRow;
    } else if (selectionState === SelectionState.insideSelection) {
        rowClassName = classes.selectedSubtitleRow;
    } else {
        rowClassName = classes.unselectedSubtitleRow;
    }

    return (
        <TableRow
            onClick={() => !textSelected && onClickSubtitle(index)}
            onMouseUp={handleMouseUp}
            ref={subtitleRef}
            className={rowClassName}
        >
            {selectionState === undefined && (
                <Tooltip
                    disabled={!showCopyButton}
                    enterDelay={1500}
                    enterNextDelay={1500}
                    title={t('subtitlePlayer.multiSubtitleSelectHelp')!}
                    placement="top"
                >
                    <TableCell className={className} style={fontStyle}>
                        {content}
                    </TableCell>
                </Tooltip>
            )}
            {selectionState !== undefined && (
                <TableCell className={className} style={fontStyle}>
                    {content}
                </TableCell>
            )}
            {/* Copy button removed for cleaner UI */}
            <TableCell className={classes.timestamp}>
                <div>
                    <span style={{ display: 'none' }}>.</span>
                    {`\n${subtitle.displayTime}\n`}
                    <span style={{ display: 'none' }}>.</span>
                </div>
            </TableCell>
        </TableRow>
    );
});

interface ResizeHandleProps extends React.HTMLAttributes<HTMLDivElement> {
    isResizing: boolean;
}

const ResizeHandle = React.forwardRef(function ResizeHandle(
    { isResizing, style, ...rest }: ResizeHandleProps,
    ref: ForwardedRef<HTMLDivElement>
) {
    return (
        <div
            ref={ref}
            style={{
                ...style,
                position: 'absolute',
                width: isResizing ? 30 : isMobile ? 20 : 5,
                left: isResizing ? -15 : -2.5,
                height: '100%',
                cursor: 'col-resize',
            }}
            {...rest}
        />
    );
});

interface MineSubtitleParams extends CardTextFieldValues {
    postMineAction: PostMineAction;
}

interface SubtitlePlayerProps {
    clock: Clock;
    extension: ChromeExtension;
    onSeek: (progress: number, shouldPlay: boolean) => void;
    onCopy: (
        subtitle: SubtitleModel,
        surroundingSubtitles: SubtitleModel[],
        postMineAction: PostMineAction,
        forceUseGivenSubtitle?: boolean,
        cardTextFieldValues?: CardTextFieldValues
    ) => void;
    /**
     * Optional hook: when a colored Metheus token inside the subtitle list is clicked.
     * Used by the Side Panel to open the PAGE popup anchored next to the browser side panel.
     */
    onMetheusWordClick?: (payload: { word: string; sentence: string; y: number }) => void;
    onOffsetChange: (offset: number) => void;
    onToggleSubtitleTrack: (track: number) => void;
    onSubtitlesHighlighted: (subtitles: SubtitleModel[]) => void;
    onResizeStart?: () => void;
    onResizeEnd?: () => void;
    autoPauseContext: AutoPauseContext;
    subtitles?: DisplaySubtitleModel[];
    subtitleCollection: SubtitleCollection<DisplaySubtitleModel>;
    length: number;
    jumpToSubtitle?: SubtitleModel;
    compressed: boolean;
    resizable: boolean;
    showCopyButton: boolean;
    loading: boolean;
    drawerOpen: boolean;
    appBarHidden: boolean;
    displayHelp?: string;
    disableKeyEvents: boolean;
    disableMiningBinds: boolean;
    lastJumpToTopTimestamp: number;
    hidden: boolean;
    disabledSubtitleTracks: { [track: number]: boolean };
    settings: AsbplayerSettings;
    keyBinder: KeyBinder;
    maxResizeWidth: number;
}

export default function SubtitlePlayer({
    clock,
    extension,
    onSeek,
    onCopy,
    onMetheusWordClick,
    onOffsetChange,
    onToggleSubtitleTrack,
    onSubtitlesHighlighted,
    onResizeStart,
    onResizeEnd,
    autoPauseContext,
    subtitles,
    subtitleCollection,
    length,
    jumpToSubtitle,
    compressed,
    resizable,
    showCopyButton,
    loading,
    drawerOpen,
    appBarHidden,
    displayHelp,
    disableKeyEvents,
    disableMiningBinds,
    lastJumpToTopTimestamp,
    hidden,
    disabledSubtitleTracks,
    settings,
    keyBinder,
    maxResizeWidth,
}: SubtitlePlayerProps) {
    const { t } = useTranslation();
    const clockRef = useRef<Clock>(clock);
    clockRef.current = clock;
    const subtitleListRef = useRef<DisplaySubtitleModel[]>(undefined);
    subtitleListRef.current = subtitles;

    // Maintain a stable array of refs across subtitle list changes so that
    // individual row refs don't get a new identity on every subtitles update.
    // This prevents jumping to subtitle when their color is updated.
    const subtitleRefsRef = useRef<RefObject<HTMLTableRowElement | null>[]>([]);
    const subtitleRefs = subtitleRefsRef.current;
    if (subtitles) {
        while (subtitleRefs.length < subtitles.length) {
            subtitleRefs.push(createRef<HTMLTableRowElement>());
        }
        while (subtitleRefs.length > subtitles.length) {
            subtitleRefs.pop();
        }
    } else {
        subtitleRefsRef.current.length = 0;
    }

    const subtitleCollectionRef = useRef<SubtitleCollection<DisplaySubtitleModel>>(subtitleCollection);
    subtitleCollectionRef.current = subtitleCollection;

    const highlightedSubtitleIndexesRef = useRef<{ [index: number]: boolean }>({});
    const [selectedSubtitleIndexes, setSelectedSubtitleIndexes] = useState<boolean[]>();
    const [highlightedJumpToSubtitleIndex, setHighlightedJumpToSubtitleIndex] = useState<number>();

    const lengthRef = useRef<number>(0);
    lengthRef.current = length;
    const hiddenRef = useRef<boolean>(false);
    hiddenRef.current = hidden;
    const lastScrollTimestampRef = useRef<number>(0);
    const requestAnimationRef = useRef<number>(undefined);
    const containerRef = useRef<HTMLDivElement>(null);
    const drawerOpenRef = useRef<boolean>(undefined);
    drawerOpenRef.current = drawerOpen;
    const appBarHeight = useAppBarHeight();
    const classes = useSubtitlePlayerStyles({ resizable, appBarHidden, appBarHeight });
    const autoPauseContextRef = useRef<AutoPauseContext>(undefined);
    autoPauseContextRef.current = autoPauseContext;
    const onSubtitlesHighlightedRef = useRef<(subtitles: SubtitleModel[]) => void>(undefined);
    onSubtitlesHighlightedRef.current = onSubtitlesHighlighted;

    // Performance optimization: Set highlight style via refs rather than React state to avoid re-renders
    const updateHighlightedSubtitleRows = () => {
        const highlightedIndexes = highlightedSubtitleIndexesRef.current;
        for (let index = 0; index < subtitleRefsRef.current.length; ++index) {
            const classList = subtitleRefsRef.current[index].current?.classList;

            if (index in highlightedIndexes) {
                classList?.add('Mui-selected');
            } else {
                classList?.remove('Mui-selected');
            }
        }
    };

    // This effect should be scheduled only once as re-scheduling seems to cause performance issues.
    // Therefore all of the state it operates on is contained in refs.
    useEffect(() => {
        const update = () => {
            const subtitleRefs = subtitleRefsRef.current;
            const clock = clockRef.current;
            const currentSubtitleIndexes: { [index: number]: boolean } = {};
            const timestamp = clock.time(lengthRef.current);

            let slice = subtitleCollectionRef.current.subtitlesAt(timestamp);
            const showing = slice.showing.length === 0 ? (slice.lastShown ?? []) : slice.showing;
            let smallestIndex: number | undefined;

            for (const s of showing) {
                currentSubtitleIndexes[s.index] = true;

                if (smallestIndex === undefined || s.index < smallestIndex) {
                    smallestIndex = s.index;
                }
            }

            if (!keysAreEqual(currentSubtitleIndexes, highlightedSubtitleIndexesRef.current)) {
                highlightedSubtitleIndexesRef.current = currentSubtitleIndexes;
                updateHighlightedSubtitleRows();
                onSubtitlesHighlightedRef.current?.(showing);

                if (smallestIndex !== undefined) {
                    const scrollToSubtitleRef = subtitleRefs[smallestIndex];
                    const allowScroll = !hiddenRef.current && Date.now() - lastScrollTimestampRef.current > 3000;

                    if (scrollToSubtitleRef?.current && allowScroll) {
                        scrollToSubtitleRef.current.scrollIntoView({
                            block: 'center',
                            inline: 'nearest',
                            behavior: 'instant',
                        });
                    }
                }
            }

            if (slice.startedShowing !== undefined) {
                autoPauseContextRef.current?.startedShowing(slice.startedShowing);
            }

            if (slice.willStopShowing !== undefined) {
                autoPauseContextRef.current?.willStopShowing(slice.willStopShowing);
            }

            requestAnimationRef.current = requestAnimationFrame(update);
        };

        requestAnimationRef.current = requestAnimationFrame(update);

        return () => {
            if (requestAnimationRef.current !== undefined) {
                cancelAnimationFrame(requestAnimationRef.current);
            }
        };
    }, []);

    const scrollToCurrentSubtitle = useCallback(() => {
        const highlightedSubtitleIndexes = highlightedSubtitleIndexesRef.current;

        if (!highlightedSubtitleIndexes) {
            return;
        }

        const indexes = Object.keys(highlightedSubtitleIndexes);

        if (indexes.length === 0) {
            return;
        }

        const scrollToSubtitleRef = subtitleRefs[Number(indexes[0])];

        scrollToSubtitleRef?.current?.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: 'instant',
        });
    }, [subtitleRefs]);

    useEffect(() => {
        if (hidden) {
            return;
        }

        function scrollIfVisible() {
            if (document.visibilityState === 'visible') {
                scrollToCurrentSubtitle();
            }
        }

        document.addEventListener('visibilitychange', scrollIfVisible);

        return () => document.removeEventListener('visibilitychange', scrollIfVisible);
    }, [hidden, subtitleRefs, scrollToCurrentSubtitle]);

    useEffect(() => {
        if (!hidden) {
            scrollToCurrentSubtitle();
        }
    }, [hidden, scrollToCurrentSubtitle]);

    useEffect(() => {
        if (hiddenRef.current) {
            return;
        }

        const subtitleRefs = subtitleRefsRef.current;

        if (!subtitleRefs || subtitleRefs.length === 0) {
            return;
        }

        const firstSubtitleRef = subtitleRefs[0];
        firstSubtitleRef?.current?.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: 'instant',
        });
    }, [lastJumpToTopTimestamp]);

    useEffect(() => {
        return keyBinder.bindAdjustOffset(
            (event, offset) => {
                event.preventDefault();
                event.stopPropagation();
                onOffsetChange(offset);
            },
            () => disableKeyEvents,
            () => subtitles
        );
    }, [keyBinder, onOffsetChange, disableKeyEvents, subtitles]);

    useEffect(() => {
        return keyBinder.bindResetOffet(
            (event) => {
                event.preventDefault();
                event.stopPropagation();
                onOffsetChange(0);
            },
            () => disableKeyEvents
        );
    }, [keyBinder, onOffsetChange, disableKeyEvents]);

    useEffect(() => {
        return keyBinder.bindOffsetToSubtitle(
            (event, offset) => {
                event.preventDefault();
                event.stopPropagation();
                onOffsetChange(offset);
            },
            () => disableKeyEvents,
            () => clock.time(length),
            () => subtitles
        );
    }, [keyBinder, onOffsetChange, disableKeyEvents, clock, subtitles, length]);

    useEffect(() => {
        return keyBinder.bindSeekToSubtitle(
            (event, subtitle) => {
                event.preventDefault();
                event.stopPropagation();
                onSeek(subtitle.start, clock.running ?? false);
            },
            () => disableKeyEvents,
            () => clock.time(length),
            () => subtitles
        );
    }, [keyBinder, onSeek, subtitles, disableKeyEvents, clock, length]);

    useEffect(() => {
        return keyBinder.bindSeekToBeginningOfCurrentSubtitle(
            (event, subtitle) => {
                event.preventDefault();
                event.stopPropagation();
                onSeek(subtitle.start, settings.alwaysPlayOnSubtitleRepeat || clock.running);
            },
            () => disableKeyEvents,
            () => clock.time(length),
            () => subtitles
        );
    }, [keyBinder, onSeek, subtitles, disableKeyEvents, clock, length, settings.alwaysPlayOnSubtitleRepeat]);

    useEffect(() => {
        return keyBinder.bindSeekBackwardOrForward(
            (event, forward) => {
                event.stopPropagation();
                event.preventDefault();
                if (forward) {
                    onSeek(Math.min(length, clock.time(length) + 10000), clock.running);
                } else {
                    onSeek(Math.max(0, clock.time(length) - 10000), clock.running);
                }
            },
            () => disableKeyEvents
        );
    }, [keyBinder, clock, length, disableKeyEvents, onSeek]);

    useEffect(() => {
        function handleScroll() {
            lastScrollTimestampRef.current = Date.now();
        }

        const table = containerRef.current;
        table?.addEventListener('wheel', handleScroll, { passive: true });
        table?.addEventListener('scroll', handleScroll, { passive: true }); // Catch scrollbar too

        return () => {
            table?.removeEventListener('wheel', handleScroll);
            table?.removeEventListener('scroll', handleScroll);
        };
    }, [containerRef, lastScrollTimestampRef]);

    useEffect(() => {
        if (hidden) {
            return;
        }

        if (!jumpToSubtitle || !subtitles) {
            return;
        }

        let jumpToIndex = -1;
        let i = 0;

        for (let s of subtitles) {
            if (s.originalStart === jumpToSubtitle.originalStart && jumpToSubtitle.text.includes(s.text)) {
                jumpToIndex = i;
                break;
            }

            ++i;
        }

        if (jumpToIndex !== -1) {
            subtitleRefs[jumpToIndex]?.current?.scrollIntoView({
                block: 'center',
                inline: 'nearest',
                behavior: 'instant',
            });
            setHighlightedJumpToSubtitleIndex(jumpToIndex);
            setTimeout(() => setHighlightedJumpToSubtitleIndex(undefined), 1000);
        }
    }, [hidden, jumpToSubtitle, subtitles, subtitleRefs]);

    const currentMockSubtitle = useCallback(() => {
        const timestamp = clock.time(length);
        const end = Math.min(timestamp + 5000, length);
        return {
            text: '',
            start: timestamp,
            originalStart: timestamp,
            end: end,
            originalEnd: end,
            track: 0,
        };
    }, [clock, length]);

    const calculateSurroundingSubtitlesForIndex = useCallback(
        (index: number) => {
            if (!subtitles || subtitles.length === 0) {
                return mockSurroundingSubtitles(currentMockSubtitle(), length, 5000);
            }

            return surroundingSubtitles(
                subtitles,
                index,
                settings.surroundingSubtitlesCountRadius,
                settings.surroundingSubtitlesTimeRadius
            );
        },
        [
            length,
            subtitles,
            currentMockSubtitle,
            settings.surroundingSubtitlesCountRadius,
            settings.surroundingSubtitlesTimeRadius,
        ]
    );

    const calculateSurroundingSubtitles = useCallback(() => {
        if (!highlightedSubtitleIndexesRef.current) {
            return [];
        }

        const index = Math.min(...Object.keys(highlightedSubtitleIndexesRef.current).map((i) => Number(i)));
        return calculateSurroundingSubtitlesForIndex(index);
    }, [calculateSurroundingSubtitlesForIndex]);

    const calculateCurrentSubtitle = useCallback(() => {
        if (!subtitles || subtitles.length === 0) {
            const timestamp = clock.time(length);
            const end = Math.min(timestamp + 5000, length);
            return {
                text: '',
                start: timestamp,
                originalStart: timestamp,
                end: end,
                originalEnd: end,
                track: 0,
            };
        }

        if (!highlightedSubtitleIndexesRef.current) {
            return undefined;
        }

        const subtitleIndexes = Object.keys(highlightedSubtitleIndexesRef.current).map((i) => Number(i));

        if (subtitleIndexes.length === 0) {
            return undefined;
        }

        const index = Math.min(...subtitleIndexes);
        return subtitles[index];
    }, [clock, subtitles, length]);

    useEffect(() => {
        return keyBinder.bindCopy(
            (event, subtitle) => {
                event.preventDefault();
                event.stopPropagation();
                onCopy(subtitle, calculateSurroundingSubtitles(), PostMineAction.none);
            },
            () => disableKeyEvents || disableMiningBinds,
            () => calculateCurrentSubtitle()
        );
    }, [
        keyBinder,
        disableKeyEvents,
        disableMiningBinds,
        calculateCurrentSubtitle,
        calculateSurroundingSubtitles,
        onCopy,
    ]);

    const copyFromExtension = useCallback(
        ({ postMineAction, text, word, definition, customFieldValues }: MineSubtitleParams) => {
            if (!subtitles || subtitles.length === 0) {
                return false;
            }

            let index = -1;

            if (text) {
                index = subtitles.findIndex((s) => s.text === text);

                if (index === -1) {
                    const trimmedText = text.trim();
                    index =
                        subtitles.filter((s) => s.text.includes(trimmedText)).length === 1
                            ? subtitles.findIndex((s) => s.text.includes(trimmedText))
                            : -1;
                }
            }

            const subtitle = index === -1 ? calculateCurrentSubtitle() : subtitles![index];

            if (subtitle) {
                const surroundingSubtitles =
                    index === -1 ? calculateSurroundingSubtitles() : calculateSurroundingSubtitlesForIndex(index);
                const cardTextFieldValues = {
                    text: index === -1 ? text : extractText(subtitle, surroundingSubtitles),
                    word,
                    definition,
                    customFieldValues,
                };
                onCopy(subtitle, surroundingSubtitles, postMineAction, true, cardTextFieldValues);
                return true;
            }

            return false;
        },
        [
            onCopy,
            calculateCurrentSubtitle,
            calculateSurroundingSubtitles,
            calculateSurroundingSubtitlesForIndex,
            subtitles,
        ]
    );

    useEffect(() => {
        if (extension.installed) {
            return extension.subscribe((message: ExtensionMessage) => {
                if (!document.hasFocus() || message.data.command !== 'copy-subtitle-with-additional-fields') {
                    return;
                }

                const copySubtitleMessage = message.data as CopySubtitleWithAdditionalFieldsMessage;
                copyFromExtension(copySubtitleMessage);
            });
        }
    }, [extension, copyFromExtension]);

    useEffect(() => {
        return keyBinder.bindToggleSubtitleTrackInList(
            (event, track) => {
                event.preventDefault();
                event.stopPropagation();
                onToggleSubtitleTrack(track);
            },
            () => disableKeyEvents
        );
    }, [keyBinder, disableKeyEvents, onToggleSubtitleTrack]);

    const mineCard = useCallback(
        (event: KeyboardEvent, postMineAction: PostMineAction) => {
            event.preventDefault();
            event.stopPropagation();
            const currentSubtitle = calculateCurrentSubtitle();

            if (currentSubtitle) {
                onCopy(currentSubtitle, calculateSurroundingSubtitles(), postMineAction);
            }
        },
        [onCopy, calculateCurrentSubtitle, calculateSurroundingSubtitles]
    );

    useEffect(() => {
        return keyBinder.bindAnkiExport(
            (event) => mineCard(event, PostMineAction.showAnkiDialog),
            () => disableKeyEvents || disableMiningBinds
        );
    }, [mineCard, keyBinder, disableKeyEvents, disableMiningBinds]);

    useEffect(() => {
        return keyBinder.bindUpdateLastCard(
            (event) => mineCard(event, PostMineAction.updateLastCard),
            () => disableKeyEvents || disableMiningBinds
        );
    }, [mineCard, keyBinder, disableKeyEvents, disableMiningBinds]);

    useEffect(() => {
        return keyBinder.bindExportCard(
            (event) => mineCard(event, PostMineAction.exportCard),
            () => disableKeyEvents || disableMiningBinds
        );
    }, [mineCard, keyBinder, disableKeyEvents, disableMiningBinds]);

    const handleClick = useCallback((index: number) => {
        const currentSubtitles = subtitleListRef.current;
        if (!currentSubtitles) {
            return;
        }

        const highlightedSubtitleIndexes = highlightedSubtitleIndexesRef.current || {};
        onSeekRef.current(
            currentSubtitles[index].start,
            !clockRef.current.running && index in highlightedSubtitleIndexes
        );
    }, []);

    // Avoid re-rendering the entire subtitle table by having handleCopy operate on refs
    const calculateSurroundingSubtitlesForIndexRef = useRef(calculateSurroundingSubtitlesForIndex);
    calculateSurroundingSubtitlesForIndexRef.current = calculateSurroundingSubtitlesForIndex;
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const onCopyRef = useRef(onCopy);
    onCopyRef.current = onCopy;
    const onSeekRef = useRef(onSeek);
    onSeekRef.current = onSeek;

    const handleCopy = useCallback((e: React.MouseEvent<HTMLButtonElement, MouseEvent>, index: number) => {
        e.preventDefault();
        e.stopPropagation();

        const currentSubtitles = subtitleListRef.current;
        if (!currentSubtitles) {
            return;
        }

        onCopyRef.current(
            currentSubtitles[index],
            calculateSurroundingSubtitlesForIndexRef.current(index),
            settingsRef.current.clickToMineDefaultAction,
            true
        );
    }, []);

    const resizeHandleRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!resizable) {
            return;
        }

        const interval = setInterval(() => {
            const resizeHandleDiv = resizeHandleRef.current;

            if (resizeHandleDiv) {
                resizeHandleDiv.style.top = `${containerRef.current?.scrollTop ?? 0}px`;
            }
        }, 1000);
        return () => clearInterval(interval);
    }, [resizable]);

    const { width, setWidth, enableResize, isResizing } = useResize({
        initialWidth: calculateInitialWidth,
        minWidth: minSubtitlePlayerWidth,
        maxWidth: maxResizeWidth,
        onResizeStart,
        onResizeEnd,
    });

    useEffect(() => {
        lastKnownWidth = width;
    }, [width, maxResizeWidth]);

    useEffect(() => {
        const listener = () => {
            lastKnownWidth = undefined;
            setWidth(calculateInitialWidth());
        };
        screen.orientation.addEventListener('change', listener);
        return () => screen.orientation.removeEventListener('change', listener);
    }, [setWidth]);

    const { dragging, draggingStartLocation, draggingCurrentLocation } = useDragging({ holdToDragMs: 750 });

    useEffect(() => {
        if (
            !dragging ||
            !draggingStartLocation ||
            !draggingCurrentLocation ||
            !subtitleRefs ||
            isResizing ||
            !showCopyButton ||
            disableKeyEvents
        ) {
            setSelectedSubtitleIndexes(undefined);
            return;
        }

        setSelectedSubtitleIndexes(
            subtitleRefs.map((ref) => {
                return intersects(draggingStartLocation, draggingCurrentLocation, ref);
            })
        );
    }, [
        dragging,
        draggingStartLocation,
        draggingCurrentLocation,
        subtitleRefs,
        isResizing,
        showCopyButton,
        disableKeyEvents,
    ]);

    useEffect(() => {
        if (
            subtitles !== undefined &&
            !dragging &&
            selectedSubtitleIndexes !== undefined &&
            selectedSubtitleIndexes.length > 0
        ) {
            const selectedSubtitles = selectedSubtitleIndexes
                .map((selected, index) => (selected ? subtitles[index] : undefined))
                .filter((s) => s !== undefined)
                .filter((s) => !disabledSubtitleTracks[s!.track]) as SubtitleModel[];

            if (selectedSubtitles.length > 0) {
                const startTimestamp = Math.min(...selectedSubtitles.map((s) => s.start));
                const endTimestamp = Math.max(...selectedSubtitles.map((s) => s.end));
                const { surroundingSubtitles } = surroundingSubtitlesAroundInterval(
                    subtitles,
                    startTimestamp,
                    endTimestamp,
                    settings.surroundingSubtitlesCountRadius,
                    settings.surroundingSubtitlesTimeRadius
                );

                if (surroundingSubtitles) {
                    const mergedSubtitle = {
                        text: selectedSubtitles.map((s) => s.text).join('\n'),
                        start: startTimestamp,
                        end: endTimestamp,
                        originalStart: Math.min(...selectedSubtitles.map((s) => s.originalStart)),
                        originalEnd: Math.max(...selectedSubtitles.map((s) => s.originalEnd)),
                        track: 0,
                    };
                    onCopy(mergedSubtitle, surroundingSubtitles, PostMineAction.showAnkiDialog, true);
                }
            }
        }

        updateHighlightedSubtitleRows();
    }, [
        dragging,
        disabledSubtitleTracks,
        selectedSubtitleIndexes,
        subtitles,
        settings.surroundingSubtitlesCountRadius,
        settings.surroundingSubtitlesTimeRadius,
        onCopy,
    ]);

    let subtitleTable: ReactNode | null = null;

    if (!subtitles || subtitles.length === 0) {
        if (!loading && displayHelp) {
            subtitleTable = !loading && displayHelp && (
                <div className={classes.noSubtitles}>
                    <Typography variant="h6">{displayHelp}</Typography>
                </div>
            );
        } else if (subtitles && subtitles.length === 0) {
            subtitleTable = (
                <div className={classes.noSubtitles}>
                    <Typography variant="h6">{t('landing.noSubtitles')}</Typography>
                </div>
            );
        }
    } else {
        const selectableTableClassName = isResizing || dragging ? classes.unselectableTable : '';

        subtitleTable = (
            <TableContainer className={`${classes.table} ${selectableTableClassName}`}>
                <Table>
                    <TableBody>
                        {subtitles.map((s: SubtitleModel, index: number) => {
                            let selectionState: SelectionState | undefined;

                            if (selectedSubtitleIndexes !== undefined) {
                                selectionState = selectedSubtitleIndexes[index]
                                    ? SelectionState.insideSelection
                                    : SelectionState.outsideSelection;
                            }

                            if (highlightedJumpToSubtitleIndex !== undefined) {
                                selectionState =
                                    highlightedJumpToSubtitleIndex === index
                                        ? SelectionState.insideSelection
                                        : SelectionState.outsideSelection;
                            }

                            return (
                                <SubtitleRow
                                    key={index}
                                    index={index}
                                    compressed={compressed}
                                    selectionState={selectionState}
                                    showCopyButton={showCopyButton}
                                    disabled={disabledSubtitleTracks[s.track]}
                                    subtitle={subtitles[index]}
                                    subtitleRef={subtitleRefs[index]}
                                    onClickSubtitle={handleClick}
                                    onCopySubtitle={handleCopy}
                                    subtitleHtml={settings.subtitleHtml}
                                    subtitleSize={settings?.subtitleSize}
                                />
                            );
                        })}
                    </TableBody>
                </Table>
            </TableContainer>
        );
    }

    const handlePointerDownCapture = useCallback(
        (e: React.PointerEvent) => {
            // Intercept clicks on Metheus tokens rendered inside dangerouslySetInnerHTML.
            // This is more reliable than a document-level listener because the subtitle list
            // may live inside complex React/MUI trees.
            const target = e.target as HTMLElement | null;
            if (!target) return;

            const wordEl = target.closest?.('.ln-word') as HTMLElement | null;
            if (!wordEl) return;

            const word = wordEl.dataset.word;
            const sentence = wordEl.dataset.sentence;
            if (!word || !sentence) return;

            // Prevent the row click handler from seeking when clicking a word.
            e.preventDefault();
            e.stopPropagation();

            const r = wordEl.getBoundingClientRect();
            const y = r.top + r.height / 2;

            onMetheusWordClick?.({ word, sentence, y });
        },
        [onMetheusWordClick]
    );

    return (
        <Paper
            square
            ref={containerRef}
            className={classes.container}
            style={{ width: resizable ? width : 'auto' }}
            onPointerDownCapture={handlePointerDownCapture}
        >
            {subtitleTable}
            {resizable && (
                <ResizeHandle
                    isResizing={isResizing}
                    onMouseDown={enableResize}
                    onTouchStart={enableResize}
                    ref={resizeHandleRef}
                />
            )}
        </Paper>
    );
}
