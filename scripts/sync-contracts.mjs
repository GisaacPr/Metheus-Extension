#!/usr/bin/env node
// Keeps common/contracts (source of truth) and its generated copy in the web app identical.
//
//   node scripts/sync-contracts.mjs            -> rewrites CONTRACT.sha256 and copies to ../Metheus/src/lib/bridge-contract
//   node scripts/sync-contracts.mjs --web DIR  -> copies to DIR
//   node scripts/sync-contracts.mjs --check    -> only checks (hash manifest + web copy when it exists)
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'common', 'contracts');
const args = process.argv.slice(2);
const check = args.includes('--check');
const webIndex = args.indexOf('--web');
const webDir = resolve(
    webIndex >= 0 ? args[webIndex + 1] : join(root, '..', 'Metheus', 'src', 'lib', 'bridge-contract')
);

const contractFiles = (dir) =>
    readdirSync(dir)
        .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
        .sort();
const normalized = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sha = (text) => createHash('sha256').update(text).digest('hex');

const manifestFor = (dir) => {
    const files = Object.fromEntries(contractFiles(dir).map((name) => [name, sha(normalized(join(dir, name)))]));
    const digest = sha(JSON.stringify(files));
    return { files, digest };
};

const manifestPath = join(source, 'CONTRACT.sha256');
const current = manifestFor(source);
const serialized = `${JSON.stringify(current, null, 2)}\n`;

if (check) {
    let ok = true;
    const stored = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : '';
    if (stored !== serialized) {
        console.error(
            'common/contracts changed without running scripts/sync-contracts.mjs (CONTRACT.sha256 is stale).'
        );
        ok = false;
    }
    if (existsSync(webDir)) {
        const web = manifestFor(webDir);
        if (web.digest !== current.digest) {
            console.error(`The web copy (${webDir}) differs from common/contracts. Run scripts/sync-contracts.mjs.`);
            ok = false;
        }
    } else {
        console.log(`No web copy at ${webDir}: skipped.`);
    }
    process.exit(ok ? 0 : 1);
}

writeFileSync(manifestPath, serialized);
if (existsSync(dirname(webDir))) {
    rmSync(webDir, { recursive: true, force: true });
    mkdirSync(webDir, { recursive: true });
    for (const name of contractFiles(source)) cpSync(join(source, name), join(webDir, name));
    cpSync(manifestPath, join(webDir, 'CONTRACT.sha256'));
    console.log(`Contract ${current.digest.slice(0, 12)} copied to ${webDir}`);
} else {
    console.log(`Manifest updated. Web dir ${webDir} not found; copy skipped.`);
}
