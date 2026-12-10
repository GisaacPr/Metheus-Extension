import { defineConfig, type PublicPathEntry } from 'wxt';
import type { ResolvedPublicFile, UserManifest, Wxt } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_PLATFORMS, STREAMING_PLATFORMS } from './src/common/platform-patterns';
import { METHEUS_BACKGROUND_HOSTS } from './src/common/background-hosts';
import { isLegacyV0Closed } from '../common/contracts/protocol';

// One version for everything: package.json (the manifest used to carry its own, stale, number).
const packageVersion: string = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')).version;

const commonAssets = [
    { srcDir: path.resolve(__dirname, '../common/locales'), destDir: 'asbplayer-locales' },
    { srcDir: path.resolve(__dirname, '../common/assets'), destDir: 'assets' },
];

const moveToPublicAssets = (srcPath: string, destPath: string, files: ResolvedPublicFile[]) => {
    const srcFiles = fs.readdirSync(srcPath);
    for (const file of srcFiles) {
        files.push({
            absoluteSrc: path.resolve(srcPath, file) as string,
            relativeDest: `${destPath}/${file}`,
        });
    }
};

const addToPublicPathsType = (srcPath: string, destPath: string, paths: PublicPathEntry[]) => {
    const srcFiles = fs.readdirSync(srcPath);
    for (const file of srcFiles) {
        paths.push({ type: 'string', path: `${destPath}/${file}` });
    }
};

// Requested at runtime when the user clicks the toolbar button (see background.ts): a fixed <all_urls>
// would give the extension every site from the moment it is installed. MV2 has no host-specific optional
// key, so there it goes in optional_permissions.
const optionalAllUrls = (manifestVersion: 2 | 3): Partial<UserManifest> =>
    manifestVersion === 3
        ? { optional_host_permissions: ['<all_urls>'] }
        : ({ optional_permissions: ['<all_urls>'] } as unknown as Partial<UserManifest>);

const metheusHostPermissions = (manifestVersion: 2 | 3): Partial<UserManifest> =>
    manifestVersion === 3 ? { host_permissions: [...METHEUS_BACKGROUND_HOSTS] } : {};

// The smart pill is the one page UI reachable from <all_urls>, and its chunks are hashed, so a 'chunks/*'
// wildcard there would expose every chunk (options, popup, dictionary...) to any site. After the build we
// replace it with the exact closure of chunks the pill HTML imports (static and dynamic). Falls back to the
// wildcard when the build output is not there (dev server), so nothing breaks.
const PILL_HTML = 'smart-hub-pill-ui.html';
const pillChunkClosure = (outDir: string): string[] | undefined => {
    try {
        const html = fs.readFileSync(path.join(outDir, PILL_HTML), 'utf8');
        const seen = new Set<string>();
        const queue = [...html.matchAll(/(?:src|href)="\/(chunks\/[^"]+\.js)"/g)].map((m) => m[1]);
        while (queue.length > 0) {
            const file = queue.pop()!;
            if (seen.has(file)) continue;
            seen.add(file);
            const code = fs.readFileSync(path.join(outDir, file), 'utf8');
            for (const m of code.matchAll(/["']\.\/([\w.-]+\.js)["']/g)) queue.push('chunks/' + m[1]);
        }
        return seen.size > 0 ? [...seen].sort() : undefined;
    } catch {
        return undefined;
    }
};

// See https://wxt.dev/api/config.html
export default defineConfig({
    modules: ['@wxt-dev/module-react'],
    srcDir: 'src',
    dev: {
        server: {
            port: 5173,
        },
    },
    zip: {
        sourcesRoot: '..',
        includeSources: ['.yarn/patches/**'],
    },
    hooks: {
        'build:manifestGenerated': (wxt: Wxt, manifest: any) => {
            const chunks = pillChunkClosure(wxt.config.outDir);
            if (!chunks) return;
            for (const entry of manifest.web_accessible_resources ?? []) {
                if (!Array.isArray(entry.resources) || !entry.resources.includes(PILL_HTML)) continue;
                entry.resources = [...entry.resources.filter((r: string) => r !== 'chunks/*'), ...chunks];
            }
        },
        'build:publicAssets': (wxt: Wxt, files: ResolvedPublicFile[]) => {
            for (const { srcDir, destDir } of commonAssets) {
                moveToPublicAssets(srcDir, destDir, files);
            }
        },
        'prepare:publicPaths': (wxt: Wxt, paths: PublicPathEntry[]) => {
            for (const { srcDir, destDir } of commonAssets) {
                addToPublicPathsType(srcDir, destDir, paths);
            }
        },
    },
    manifest: ({ browser, manifestVersion, mode }) => {
        let manifest: UserManifest = {
            name: '__MSG_extensionName__',
            description: '__MSG_extensionDescription__',
            version: packageVersion,
            action: { default_title: 'Metheus' },
            default_locale: 'en',
            icons: {
                // SVG works in Chrome MV3 (and modern Firefox), but keeping PNGs ensures maximum compatibility
                // across browsers/stores. We generate these PNGs from the SVG with transparent background.
                '16': 'icon/icon16.png',
                '48': 'icon/icon48.png',
                '128': 'icon/icon128.png',
            },
            // Only what a web page (or the frame the extension injects into it) has to load, and only where
            // it is used: video UI and page scripts on the streaming sites, the shared pieces on the supported
            // sites, and the smart pill (the one thing a user can activate on any page) everywhere.
            web_accessible_resources: [
                {
                    resources: [
                        'netflix-page.js',
                        'crunchyroll-page.js',
                        'youtube-page.js',
                        'stremio-page.js',
                        'tver-page.js',
                        'bandai-channel-page.js',
                        'amazon-prime-page.js',
                        'hulu-page.js',
                        'hulu-jp-page.js',
                        'iwanttfc-page.js',
                        'disney-plus-page.js',
                        'apps-disney-plus-page.js',
                        'viki-page.js',
                        'unext-page.js',
                        'emby-jellyfin-page.js',
                        'osnplus-page.js',
                        'bilibili-page.js',
                        'nrk-tv-page.js',
                        'plex-page.js',
                        'areena-yle-page.js',
                        'hbo-max-page.js',
                        'cijapanese-page.js',
                        'nijapanese-page.js',
                        'svt-play-page.js',
                        'ur-play-page.js',
                        'rutube-page.js',
                        'okru-page.js',
                        'vkvideo-page.js',
                        'dreaming-page.js',
                    ],
                    matches: STREAMING_PLATFORMS,
                },
                {
                    resources: [
                        'base-generic-page.js',
                        'aggressive-generic-page.js',
                        'chunks/*',
                        'fonts/*',
                        'asbplayer-locales/*',
                        'icon/image.png',
                        'mobile-video-overlay-ui.html',
                        'mp3-encoder-worker.js',
                        'pgs-parser-worker.js',
                        'video-data-sync-ui.js',
                        'video-select-ui.js',
                        'notification-ui.js',
                        'page-favicons/*',
                    ],
                    matches: ALL_PLATFORMS,
                },
                {
                    resources: ['smart-hub-pill-ui.html', 'assets/smart-hub-pill-ui-*.css', 'chunks/*'],
                    matches: ['<all_urls>'],
                },
            ],
        };

        let commands: Browser.runtime.Manifest['commands'] = {
            'copy-subtitle': {
                description: '__MSG_shortcutMineSubtitleDescription__',
            },
            'metheus-toggle-popup': {
                // Chrome only allows up to 4 commands with suggested_key.
                // The user can still assign a shortcut manually in chrome://extensions/shortcuts
                description: 'Toggle Metheus popup',
            },
            'copy-subtitle-with-dialog': {
                suggested_key: {
                    default: 'Ctrl+Shift+X',
                    mac: 'MacCtrl+Shift+X',
                },
                description: '__MSG_shortcutMineSubtitleAndOpenDialogDescription__',
            },
            'toggle-video-select': {
                suggested_key: {
                    default: 'Ctrl+Shift+F',
                    mac: 'MacCtrl+Shift+F',
                },
                description: '__MSG_shortcutSelectSubtitleTrackDescription__',
            },
            'export-card': {
                description: '__MSG_shortcutExportCardDescription__',
            },
            // No 'take-screenshot': it only filled the image of the Anki dialog, which is gone, and its
            // Ctrl+Shift+V took Chrome's "paste as plain text" on every page (2026-11-19).
            'toggle-recording': {
                description: '__MSG_shortcutToggleRecordingDescription__',
            },
        };

        if (mode === 'development') {
            commands['wxt:reload-extension'] = {
                description: 'Reload the extension during development',
                // Normally there is a suggested key for this, but Chrome only supports up to 4 suggested keys.
                // suggested_key: {
                //     default: 'Alt+R',
                // },
            };
        }

        let permissions = ['tabs', 'storage', 'unlimitedStorage'];

        if (browser === 'chrome') {
            permissions = [
                ...permissions,
                'tabCapture',
                'activeTab',
                'contextMenus',
                'sidePanel',
                'offscreen',
                'scripting',
            ];

            manifest = {
                ...manifest,
                minimum_chrome_version: '116',
                // Key removed to auto-generate a new valid ID and fix load error
                commands,
                ...metheusHostPermissions(manifestVersion),
                // "Activar en esta página" asks for the one site (PopupUi.tsx) so its script comes back on reload.
                // Without the optional key Chrome refused that request and the activation died with the tab.
                ...optionalAllUrls(manifestVersion),
                // v0 compatibility window (see LEGACY_V0_SUNSET_AT_MS in common/contracts/protocol.ts): once it is
                // closed the build stops declaring the external channel; the bridge content script is the only door.
                ...(isLegacyV0Closed()
                    ? {}
                    : {
                          externally_connectable: {
                              // Chrome match patterns do not allow explicit port wildcards; localhost/127.0.0.1
                              // patterns without a port cover local dev. Only development builds list them: a production
                              // manifest answers https://metheus.app and nothing else (no http, no local pages).
                              matches:
                                  mode === 'development'
                                      ? ['https://metheus.app/*', 'http://localhost/*', 'http://127.0.0.1/*']
                                      : ['https://metheus.app/*'],
                          },
                      }),
            };
        }

        if (browser === 'firefox') {
            permissions = [...permissions, 'contextMenus', 'webRequest', 'webRequestBlocking', 'clipboardWrite'];
            // Background fetches (Metheus API, CDN, dictionaries, AnkiConnect) need host access before the
            // optional <all_urls> is granted. MV2 declares hosts inside `permissions`.
            if (manifestVersion === 2) permissions = [...permissions, ...METHEUS_BACKGROUND_HOSTS];

            manifest = {
                ...manifest,
                ...optionalAllUrls(manifestVersion),
                ...metheusHostPermissions(manifestVersion),
                commands,
                browser_specific_settings: {
                    gecko: {
                        id: 'metheusextension-firefox@metheus.app',
                    },
                },
            };
        }

        return {
            ...manifest,
            permissions,
        };
    },
    vite: () => ({
        plugins: [tailwindcss()],
        resolve: {
            alias: {
                '@metheus/common': path.resolve(__dirname, '../common'),
                util: path.resolve(__dirname, 'src/shims/util-shim.ts'),
                'node:util': path.resolve(__dirname, 'src/shims/util-shim.ts'),
                'util.inspect': path.resolve(__dirname, 'src/shims/util-shim.ts'),
            },
        },
    }),
});
