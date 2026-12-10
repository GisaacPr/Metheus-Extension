// Hosts the extension fetches from privileged contexts (background, extension pages). Without an explicit
// host permission those fetches are plain CORS requests from chrome-extension://<id>, and the hosts below
// either send no Access-Control-Allow-Origin for that origin (jisho.org, tatoeba.org, krdict), only allow
// https://metheus.app (cdn.metheus.app, B2 bucket rule) or only http://localhost (AnkiConnect). Removing one
// does not fail the build: the matching feature silently falls back or fails at runtime. Keep this list in
// sync with local/1_docs/extension/04_dev_release.md and with background-hosts.test.ts.
export const METHEUS_BACKGROUND_HOSTS = [
    // Metheus web app and API (background API calls, bridge).
    'https://metheus.app/*',
    'https://www.metheus.app/*',
    // Dictionary packs and manifest (dictionary-downloader.ts); B2 bucket CORS only allows https://metheus.app.
    'https://cdn.metheus.app/*',
    // Online dictionary providers without permissive CORS (services/online-dictionary).
    'https://jisho.org/*',
    'https://tatoeba.org/*',
    'https://krdict.korean.go.kr/*',
    // AnkiConnect (default http://127.0.0.1:8765, configurable); a match pattern without port covers any port.
    'http://127.0.0.1/*',
    'http://localhost/*',
];
