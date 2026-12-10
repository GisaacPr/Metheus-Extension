<div align="center">

<a href="https://metheus.app/extension"><img src="docs/assets/hero.jpg" alt="Metheus showing a Spanish subtitle on a paused show, with a pop-up translating the clicked word" width="100%"></a>

# Metheus: learn languages with dual subtitles on Netflix and YouTube

Watch what you already watch. Read the line in two languages, click any word for its meaning, and save it as a flashcard in one click.

<a href="https://chromewebstore.google.com/detail/megcmimgojgpnhkenbgdjbklbmcpglcf"><img src="docs/assets/add-to-chrome.svg" alt="Add to Chrome" height="44"></a>
<a href="https://addons.mozilla.org/firefox/addon/metheus-app/"><img src="docs/assets/add-to-firefox.svg" alt="Add to Firefox" height="44"></a>
<a href="https://microsoftedge.microsoft.com/addons/detail/metheus-extension-langua/khghbiiioebiljnnmfmlaeppffoffhpa"><img src="docs/assets/add-to-edge.svg" alt="Add to Edge" height="44"></a>

[Website](https://metheus.app) · [What it does](#what-it-does) · [Supported sites](#supported-sites) · [Build it yourself](#build-it-yourself) · [FAQ](#faq)

</div>

## What it does

Metheus is a free browser extension for learning languages from real video and real web pages. It works on Netflix, YouTube, Disney+, Prime Video and more than 25 other sites, and it is open source under AGPL-3.0.

https://github.com/user-attachments/assets/06f54b53-504c-4d49-8db2-f5f8df536543

- **Dual subtitles.** The original line with your own language underneath. Hide the translation when you want a challenge.
- **Click-to-translate dictionary.** Click a word in a subtitle, or select one on any web page, and get its meaning in that sentence. Dictionaries download once and also work offline.
- **One-click flashcards.** Save a word with its full sentence, the audio of the line and a screenshot of the scene. This is often called sentence mining.
- **Words colored by what you know.** New, learning and known words get different colors, on subtitles and on any page.
- **Study controls.** Repeat the last line, pause after each line, jump between lines, and fix subtitle timing from the keyboard.

<table>
<tr>
<td width="50%"><img src="docs/assets/review.jpg" alt="A review card with the scene's screenshot, the word esperar and its sentence"></td>
<td width="50%"><img src="docs/assets/sites.jpg" alt="Logos of Netflix, YouTube, Disney+, Prime Video, Max, Crunchyroll and Twitch, and flags of the 10 languages"></td>
</tr>
<tr>
<td align="center">Saved words come back as cards with their scene</td>
<td align="center">Works where you already watch</td>
</tr>
</table>

## How it works

1. Install the extension and create your free account at [metheus.app](https://metheus.app).
2. Play a video in the language you are learning.
3. Read both lines and click the words you don't know.
4. Save the useful ones. They become flashcards on metheus.app, scheduled with FSRS spaced repetition.

## Languages

You can learn **English, Spanish, French, German, Italian, Portuguese, Russian, Japanese, Korean and Chinese**. The interface is translated into 20 languages.

## Supported sites

| Kind | Sites |
| --- | --- |
| Streaming | Netflix, YouTube, Disney+, Prime Video, Max, Hulu, Crunchyroll, Twitch, Viki, Bilibili |
| Japan | U-NEXT, TVer, Hulu Japan, Bandai Channel, Comprehensible Japanese |
| Europe and more | NRK TV, SVT Play, UR Play, Yle Areena, OSN+, iWantTFC, Rutube, OK.ru, VK Video, Dreaming |
| Your own media | Plex, Jellyfin, Emby, Stremio, Internet Archive, local video files |
| Reading | Any web page: dictionary and word colors |

Metheus is an independent project. It is not affiliated with any of these services.

## Build it yourself

The store packages are built from this source. You need Node.js 22 or newer, which includes Corepack.

```bash
git clone https://github.com/GisaacPr/Metheus-Extension.git
cd Metheus-Extension
corepack yarn install

# Chrome and Edge (Manifest V3): output in extension/.output/chrome-mv3
corepack yarn workspace @metheus/extension run build

# Firefox (Manifest V2): output in extension/.output/firefox-mv2
corepack yarn workspace @metheus/extension run build:firefox
```

To load your build in Chrome, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick `extension/.output/chrome-mv3`.

For live reload while you edit, run `corepack yarn workspace @metheus/extension run dev`.

### Project layout

| Folder | What is in it |
| --- | --- |
| `extension/` | The extension itself, built with [WXT](https://wxt.dev) and React: content scripts, background, popup and side panel |
| `common/` | Shared code: subtitle parsing, settings, the word-level engine and the interface texts |
| `docs/` | Notes on playback features |

[ARCHITECTURE.md](ARCHITECTURE.md) explains how the parts talk to each other. [CHANGELOG.md](CHANGELOG.md) lists what changed in each version.

## FAQ

**Is Metheus free?**
Yes. The extension and the website are free, with no ads and no card.

**Is it open source?**
The extension is, under AGPL-3.0. This repository gets one commit for each version published in the stores, so you can read the code and build the same package yourself. The metheus.app website is not open source.

**Which sites does it work on?**
Netflix, YouTube, Disney+, Prime Video, Max, Crunchyroll and the rest of the [list above](#supported-sites). The dictionary and word colors work on any web page.

**Do I need an account?**
Yes, a free one. It keeps your words and cards saved and in sync between your devices.

**What does the extension do with my data?**
It reads the page only to draw subtitles, the dictionary and the word colors. It shows no ads and does not sell data. Your study data stays on your device and syncs to your own Metheus account. See [PRIVACY.md](PRIVACY.md).

**How is it related to asbplayer?**
Metheus started as a fork of [asbplayer](https://github.com/killergerbah/asbplayer), which is MIT-licensed. The subtitle and player groundwork comes from there. The dictionary, word colors, flashcard flow and sync were built for Metheus. See [PROVENANCE.md](PROVENANCE.md).

**Can I use my Anki decks?**
Yes. You can import `.apkg` files on metheus.app, media included.

## Bugs and ideas

Found a bug, or want a site supported? [Open an issue](https://github.com/GisaacPr/Metheus-Extension/issues) with the page link and what you saw.

Pull requests are not accepted for now. Metheus is a one-person project and fixes are made in the main codebase. You are free to fork it under the license. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[AGPL-3.0](LICENSE.md). Code inherited from asbplayer keeps its MIT notice, which is included in the same file.
