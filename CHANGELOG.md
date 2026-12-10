# Changelog

All notable changes to the Metheus Extension will be documented in this file.

## [1.2.5] - 2026-11-25

- Subtitle controls next to the line (previous, repeat, next, auto-pause) with a drag handle to move them; YouTube subtitles scale in small players, auto tracks are joined by sentence, `>>` speaker marks removed.
- Dictionary popup: the sense is chosen from the context and the line's translation (via the web), definitions translated into the native language, two-line example sentence; English possessives (commitment's) resolve to the base word; one-letter words (I, a, y, 人) get their status.
- Japanese is split into words with a lexicon on top of the browser's ICU segmenter.
- Immersion time watched with subtitles on streaming sites reaches the web statistics; a mined word keeps where it came from (platform, title, link, sentence).
- YouTube and Netflix subtitles are shared with the web (at most 100 a day, no repeats); word counters on the YouTube thumbnail you point at.
- Daily counter and streak follow the local study day (04:00) like the web, and start from zero on a new day; a word marked from the side panel or after switching accounts is no longer lost.
- Performance: marking a word rewrites only the part of the vocabulary that holds it; the pill, popup, side panel and colorizer count words without re-reading the whole vocabulary; lighter content scripts (video.js -29 %, page colorizer -16 %).
- Subtitles: the previous video's subtitles no longer land on the new one, `\h` and `<br>` are handled, segmented tracks are not merged into track 0, the hidden track no longer pauses or repeats.
- Page painting keeps the page's own text nodes intact when turned off and no longer splits paragraphs; shortcuts are ignored while typing in a field (also inside shadow roots).
- Reliability: listeners, recorders and timers are released when the extension context is invalidated; no unhandled rejections when a tab is closed; bulk export follows the on/off switch and does not skip lines without the web's ACK; mining several cards without a Metheus tab opens just one.
- Removed the new-version notice; store listing rewritten and localized in 13 languages.

## [1.2.4] - 2026-11-12

- Dictionary v2: word forms resolve to the base word, the sense is chosen from the surrounding words, and translations are per sense; packages update themselves by revision. Lookups go by shards (~3 ms) with an LRU cache.
- Dual subtitles translated line by line in the browser, with the translated line reserved under the original and shown at once from the pill.
- Page painter and caption hunter: known/new words are painted on regular pages (only what is visible, late blocks re-judged, never the page's own UI), YouTube comments included; "Activate on this page" asks for the site permission once and survives reloads.
- Dictionary popup shares the web's design; texts in px inside the popup; extension texts translated into every supported language.
- Security: the page can no longer create cards, change word status, press the dictionary popup, talk to the pill or trigger shortcuts with synthetic events; subtitle tracks sent by the page are not fetched from metheus.app, localhost or private ranges.
- Reliability: mining ACK retries without double counting, known-word replica written only by the background, subtitle download errors visible, no listener leaks in popup, pill, settings and colorizer; accented words keep their accents and fr/it elisions are split.
- Icons and logo with the Teo mascot; `unlimitedStorage` and explicit host permissions for the CDN, online dictionaries and AnkiConnect.
- Removed inherited asbplayer pieces: web player workspace, welcome tutorial, Crowdin pipeline, L+1 engine and the unused update-last-card shortcut.

## [1.2.3] - 2026-10-27

- `METHEUS_UPDATE_CONFIG` declares the optional `accountId` in the shared contract (`UpdateConfigMessage`, `common/contracts`): the account the config belongs to, which the web already sent. The extension compares it with the handshake of the tab that posted it and drops the config when it is not that tab's account (a late config of the previous account after a switch); a malformed `accountId` is dropped too. A message without the field is applied as before, so an older web keeps working.

## [1.2.2] - 2026-10-27

- Live word updates (`word-status-updated`) and setting changes (`extension-settings-updated`) pushed to the web now carry `accountId`: the account the receiving tab answered the handshake with. After an account switch the web can tell a push of the previous account from one of the current account, instead of relying on the extension having routed it in time. The field is optional in the shared contract (`common/contracts`, `stampPushAccount`): a web that does not know it ignores it, and cards, the bare "new data" signal and the request/response traffic are unchanged.

## [1.2.1] - 2026-10-27

- Per-user web database: cards, live words and setting changes are pushed only to the Metheus tab that answered the handshake with the account the extension holds, and each card carries the account it was mined under. Nothing is written to another account when the user signs out and in with a different one; cards of another account wait in the outbox until that account signs in again.
- The "save card" handler goes through the idempotent outbox (`cardUid`, delivered only on the web's ACK) like every other mining path, and a legacy `AUTH_PUSH`/`AUTH_SUCCESS` flushes the pending cards.
- The light theme no longer crashes the popup and options page (a missing text palette); added a regression test.
- Popup and in-page surfaces: 44 px touch targets on mobile, readable default copy in English (previously mixed Spanish), "Pending cards" and the disabled Send-to-web action explain themselves, loading states announced to screen readers and respecting reduced motion, dictionary tabs wired as real tabs (arrow keys, `tabpanel`), no colored side stripe on the hover translation, keyboard focus rings on the subtitle appearance panel.
- Cards without a chosen deck go to "Inbox" (the fixed deck of the bridge contract); the settings copy said "New Deck".
- Tooling: Prettier tolerates CRLF checkouts and the `srt-parser` jest transform works on Windows.

## [1.2.0] - 2026-10-22

- Playback parity audit (I-18): dual subtitles (up to three tracks, keys 1-3), previous/next/repeat line, speed and auto-pause already ship with the inherited player; documented in `docs/PLAYBACK-PARITY.md`.
- Settings now expose the auto-pause moment (at the end or at the start of each line) and a new option "Start videos with auto-pause on" (`autoPauseOnStart`, off by default).

## [1.1.1] - 2026-10-22

- The smart pill page, reachable from any site, now exposes only the chunks it imports instead of every `chunks/*` file.
- The bridge handshake is tied to the page origin: a tab that navigates or reloads loses it and must answer a new HELLO.
- Transitive dependencies raised within their ranges (audit advisories 125 to 45); the in-memory translation cache is capped.
- `pull-loc` workflow: ids on every step, read-only default permissions.

## [1.1.0] - 2026-10-22

- Bulk export waits for the web's ACK of each card (times out after 20 s and keeps the card queued).
- Words travel by differences: the web sends one snapshot and then versioned deltas (also removed and ignored words); the backpack CLEAR carries per-word revisions so a change made between GET and CLEAR is not lost. HELLO announces the `words-delta` feature; older webs/extensions keep the full-config path.
- Firefox desktop (MV2): the whole exchange runs through the bridge content script (no external channel needed); the daily mined count no longer depends on `storage.session`.
- The manifest version now comes from `extension/package.json` (it was fixed at 1.0.3).
- v0 compatibility window prepared (`LEGACY_V0_SUNSET_AT_MS`, `LEGACY_V0_ENFORCE_SUNSET` in the shared contract); `externally_connectable` is still declared.

## [1.0.0] - 2026-02-10

### Initial Public Release

- **Metheus Identity**: Released publicly as **Metheus Extension** with its own product direction and repository.
- **Repo Structure**: Migrated to a dedicated repository/monorepo structure.
- **License**: Preserved attribution for inherited third-party portions while establishing Metheus-owned code under AGPLv3.

### New Features

- **Metheus Sync**: One-click sync with Metheus platform.
- **Subtitle Colorization**: Subtitles are now colored based on your vocabulary knowledge (Unknown/Learning/Known).
- **L+1 Engine**: Smart highlighting of comprehensible input.
- **Offline Dictionary**: Integrated dictionary support for 20+ languages.
- **Card Export**: Direct export to Metheus decks instead of Anki (Anki support preserved via legacy settings).

### Architecture

- **Package Names**: Scoped under `@metheus/*`.
- **CI/CD**: Simplified verification pipelines.
