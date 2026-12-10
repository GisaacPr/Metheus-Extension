import React, { useId } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

/**
 * The settings building blocks shared by the popup, the options page and the side panel:
 * a group title, and a field with its label above the control (and the current value on the right, for sliders).
 * Every field of every surface goes through here, so all of them keep the same label and the same spacing.
 */

export const SettingsGroup: React.FC<{ title: React.ReactNode; children: React.ReactNode }> = ({ title, children }) => {
    const titleId = useId();
    return (
        <Box component="section" aria-labelledby={titleId} sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
            <Typography id={titleId} component="h3" variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
                {title}
            </Typography>
            {children}
        </Box>
    );
};

export const SettingsStack: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{children}</Box>
);

interface FieldProps {
    label: React.ReactNode;
    /** The current value, shown at the end of the label row (sliders). */
    value?: React.ReactNode;
    /** Receives the label's id: pass it as `aria-labelledby` (or `labelId` on a Select). */
    children: (labelId: string) => React.ReactNode;
}

export const SettingsField: React.FC<FieldProps> = ({ label, value, children }) => {
    const labelId = useId();
    return (
        <Box>
            <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mb: 0.75 }}>
                <Typography id={labelId} variant="body2" color="text.secondary">
                    {label}
                </Typography>
                {/* dir auto: in Arabic "32 px" read "px 32"; a translated value keeps its own direction. */}
                {value !== undefined && (
                    <Typography variant="body2" dir="auto" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                        {value}
                    </Typography>
                )}
            </Box>
            {children(labelId)}
        </Box>
    );
};

interface SegmentedProps<T extends string> {
    labelId: string;
    describedBy?: string;
    value: T;
    options: { value: T; label: React.ReactNode }[];
    onChange: (value: T) => void;
}

/** A few exclusive choices: native radios (arrow keys and focus from the browser) drawn as segments. */
export function SegmentedControl<T extends string>({
    labelId,
    describedBy,
    value,
    options,
    onChange,
}: SegmentedProps<T>) {
    const name = useId();
    return (
        <Box
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            sx={{ display: 'flex', gap: '4px', p: '4px', borderRadius: '999px', bgcolor: 'action.hover' }}
        >
            {options.map((option) => {
                const checked = value === option.value;
                return (
                    <Box
                        key={option.value}
                        component="label"
                        sx={{
                            flex: 1,
                            position: 'relative',
                            minHeight: 32,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: '999px',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer',
                            userSelect: 'none',
                            color: checked ? 'background.paper' : 'text.secondary',
                            bgcolor: checked ? 'text.primary' : 'transparent',
                            '@media (hover: hover)': {
                                '&:hover': { bgcolor: checked ? 'text.primary' : 'action.selected' },
                            },
                            '&:has(input:focus-visible)': {
                                outline: '2px solid',
                                outlineColor: 'text.primary',
                                outlineOffset: '2px',
                            },
                        }}
                    >
                        <input
                            type="radio"
                            name={name}
                            value={option.value}
                            checked={checked}
                            onChange={() => onChange(option.value)}
                            style={{ position: 'absolute', opacity: 0, width: 1, height: 1, margin: 0 }}
                        />
                        {option.label}
                    </Box>
                );
            })}
        </Box>
    );
}

interface ColorProps {
    labelId: string;
    value: string;
    onChange: (value: string) => void;
}

/** The native color input, kept focusable and clickable, laid over a swatch and its hex code. */
export const ColorField: React.FC<ColorProps> = ({ labelId, value, onChange }) => (
    <Box
        component="label"
        sx={{
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            gap: 1.25,
            minHeight: 40,
            px: 1,
            // The same outline as the selects around it.
            borderRadius: 1,
            border: '1px solid',
            borderColor: (theme) => (theme.palette.mode === 'dark' ? 'rgba(255,255,255,.23)' : 'rgba(0,0,0,.23)'),
            cursor: 'pointer',
            '&:has(input:focus-visible)': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: '2px' },
        }}
    >
        <Box
            aria-hidden="true"
            sx={{
                width: 24,
                height: 24,
                borderRadius: '6px',
                bgcolor: value,
                boxShadow: 'inset 0 0 0 1px rgba(127,127,127,.5)',
                flexShrink: 0,
            }}
        />
        {/* Left to right also in Arabic: "#ffffff" read "ffffff#". */}
        <Typography variant="body2" dir="ltr" sx={{ fontVariantNumeric: 'tabular-nums', textTransform: 'uppercase' }}>
            {value}
        </Typography>
        <input
            type="color"
            aria-labelledby={labelId}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer' }}
        />
    </Box>
);
