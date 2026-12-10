import { createTheme as createMuiTheme, PaletteMode } from '@mui/material/styles';
import { PRIME } from './prime';

// The cyan accent is fine on dark surfaces but only 1.4:1 on white. On the light theme, text, outlines and the
// checked state of controls use this darker teal (6.2:1 on white); filled buttons keep the accent.
const LIGHT_ACCENT_TEXT = '#006b7a';

export const createTheme = (themeType: PaletteMode, direction: 'ltr' | 'rtl' = 'ltr') => {
    const dark = themeType === 'dark';
    return createMuiTheme({
        direction,
        palette: {
            primary: {
                main: PRIME.color.accent,
                light: PRIME.color.accentHover,
                dark: PRIME.color.accentActive,
                contrastText: PRIME.color.onAccent,
            },
            error: {
                main: PRIME.color.danger,
            },
            background: {
                default: 'rgba(0, 0, 0, 0)',
                paper: dark ? PRIME.color.paper : PRIME.color.paperLight,
            },
            divider: dark ? PRIME.color.divider : 'rgba(0, 0, 0, 0.12)',
            // An explicit `text: undefined` overrides MUI's default light palette and every component that reads
            // `palette.text.primary` throws: the key is only present in dark mode.
            ...(dark
                ? {
                      text: {
                          primary: PRIME.color.text,
                          secondary: PRIME.color.textSecondary,
                          disabled: PRIME.color.textMuted,
                      },
                  }
                : {}),
            mode: themeType as PaletteMode,
        },
        shape: { borderRadius: PRIME.radius.md },
        components: {
            // Only where CssBaseline renders (popup, options, side panel): the native Windows bar was square with
            // arrows. Same thin rounded thumb as the dictionary popup (ui/styles.css). No scrollbar-width/-color:
            // Chrome ignores the ::-webkit rules on an element that sets them.
            MuiCssBaseline: {
                styleOverrides: {
                    '*::-webkit-scrollbar': { width: 10, height: 10 },
                    '*::-webkit-scrollbar-track': { background: 'transparent' },
                    '*::-webkit-scrollbar-button': { display: 'none', width: 0, height: 0 },
                    '*::-webkit-scrollbar-corner': { background: 'transparent' },
                    '*::-webkit-scrollbar-thumb': {
                        // The transparent border keeps a 6 px thumb inside a 10 px gutter, clear of the edge.
                        border: '2px solid transparent',
                        backgroundClip: 'padding-box',
                        borderRadius: 9999,
                        backgroundColor: dark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(0, 0, 0, 0.25)',
                    },
                    '*::-webkit-scrollbar-thumb:hover': {
                        backgroundColor: dark ? 'rgba(255, 255, 255, 0.38)' : 'rgba(0, 0, 0, 0.4)',
                    },
                },
            },
            MuiButton: {
                styleOverrides: {
                    root: { textTransform: 'uppercase' },
                    // MUI spaces the icons with physical margins and the pages have no RTL style plugin: in Arabic the
                    // icon went to the right with its gap on the outside, over the first letters of the label.
                    startIcon: ({ ownerState }) => ({
                        marginLeft: 0,
                        marginRight: 0,
                        marginInlineStart: ownerState.size === 'small' ? -2 : -4,
                        marginInlineEnd: 8,
                    }),
                    endIcon: ({ ownerState }) => ({
                        marginLeft: 0,
                        marginRight: 0,
                        marginInlineStart: 8,
                        marginInlineEnd: ownerState.size === 'small' ? -2 : -4,
                    }),
                    ...(dark
                        ? {}
                        : {
                              outlinedPrimary: { color: LIGHT_ACCENT_TEXT, borderColor: LIGHT_ACCENT_TEXT },
                              textPrimary: { color: LIGHT_ACCENT_TEXT },
                          }),
                },
            },
            // Same for the label next to a radio or a switch: in Arabic the -11 px that tucks the control's padding
            // in went to the outer side and the row started 16 px in from the edge.
            MuiFormControlLabel: {
                styleOverrides: {
                    root: ({ ownerState }) =>
                        ownerState.labelPlacement === 'start'
                            ? { marginLeft: 0, marginRight: 0, marginInlineStart: 16, marginInlineEnd: -11 }
                            : ownerState.labelPlacement === 'top' || ownerState.labelPlacement === 'bottom'
                              ? {}
                              : { marginLeft: 0, marginRight: 0, marginInlineStart: -11, marginInlineEnd: 16 },
                },
            },
            ...(dark
                ? {}
                : {
                      MuiTab: {
                          styleOverrides: { root: { '&.Mui-selected': { color: LIGHT_ACCENT_TEXT } } },
                      },
                      MuiTabs: {
                          styleOverrides: { indicator: { backgroundColor: LIGHT_ACCENT_TEXT } },
                      },
                      MuiRadio: {
                          styleOverrides: { root: { '&.Mui-checked': { color: LIGHT_ACCENT_TEXT } } },
                      },
                      MuiCheckbox: {
                          styleOverrides: { root: { '&.Mui-checked': { color: LIGHT_ACCENT_TEXT } } },
                      },
                      // A focused label ("Tema" after picking a radio) took the cyan accent: 1.3:1 on white.
                      MuiFormLabel: {
                          styleOverrides: { root: { '&.Mui-focused': { color: LIGHT_ACCENT_TEXT } } },
                      },
                      // Values next to the sliders ("36px", "Bottom 30%"), the version link in About, the sliders,
                      // the switches and the selected toggle (Shortcuts / Details) were cyan on white too.
                      MuiTypography: {
                          variants: [{ props: { color: 'primary' }, style: { color: LIGHT_ACCENT_TEXT } }],
                      },
                      MuiLink: {
                          variants: [{ props: { color: 'primary' }, style: { color: LIGHT_ACCENT_TEXT } }],
                      },
                      MuiSlider: {
                          variants: [{ props: { color: 'primary' }, style: { color: LIGHT_ACCENT_TEXT } }],
                      },
                      MuiSwitch: {
                          styleOverrides: {
                              switchBase: {
                                  '&.MuiSwitch-colorPrimary.Mui-checked': { color: LIGHT_ACCENT_TEXT },
                                  '&.MuiSwitch-colorPrimary.Mui-checked + .MuiSwitch-track': {
                                      backgroundColor: LIGHT_ACCENT_TEXT,
                                  },
                              },
                          },
                      },
                      MuiToggleButton: {
                          styleOverrides: {
                              root: { '&.Mui-selected.MuiToggleButton-primary': { color: LIGHT_ACCENT_TEXT } },
                          },
                      },
                      // The focused field (border of an outlined one, underline of a filled one) is its focus ring.
                      MuiOutlinedInput: {
                          styleOverrides: {
                              root: {
                                  '&.MuiInputBase-colorPrimary.Mui-focused .MuiOutlinedInput-notchedOutline': {
                                      borderColor: LIGHT_ACCENT_TEXT,
                                  },
                              },
                          },
                      },
                      MuiFilledInput: {
                          styleOverrides: {
                              root: { '&.MuiInputBase-colorPrimary::after': { borderBottomColor: LIGHT_ACCENT_TEXT } },
                          },
                      },
                  }),
        },
    });
};
