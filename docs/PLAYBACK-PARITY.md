# Playback parity with Language Reactor (I-18)

Audit of what the inherited asbplayer player already offers, and the one gap closed in 1.2.0.

| Feature                                | Status                                                                                                                       | Where                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Dual subtitles                         | Already present: up to 3 simultaneous tracks, per-track toggle keys `1`, `2`, `3` and per-track styling (`subtitleTracksV2`) | `common/settings`, `subtitle-controller.ts` |
| Previous / next / restart current line | Already present: `left`, `right`, `up`                                                                                       | `keyBindSet.seekToPreviousSubtitle` etc.    |
| Repeat current line                    | Already present: `shift+R` (`PlayMode.repeat`)                                                                               | `binding.ts`                                |
| Playback speed                         | Already present: `ctrl+shift+[` and `ctrl+shift+]`, step `speedChangeStep`                                                   | `keyBindSet`                                |
| Auto-pause                             | Already present: `shift+P` (`PlayMode.autoPause`), moment set by `autoPausePreference`                                       | `binding.ts`                                |

Real gaps found:

1. `autoPausePreference` had no control in the simplified settings UI. Now a radio group in the Metheus settings tab.
2. Auto-pause always started off on each video. New setting `autoPauseOnStart` (default `false`): when on, the video starts in auto-pause once subtitles are loaded (`extension/src/services/auto-pause-start.ts`, tested).

Not touched: asbplayer family files (parsers, adapters), bridge v1 contract and `PROTOCOL_VERSION`, word states 1-4/5.
