# Contributing to Metheus Extension

Thanks for taking the time to look at the code.

## Bugs and ideas

[Open an issue](https://github.com/GisaacPr/Metheus-Extension/issues). For a bug, include the page link, your browser, and what you saw versus what you expected. A screenshot helps a lot.

## Pull requests

Pull requests are not accepted for now. Metheus is a one-person project, and this repository is published one commit per released version, so fixes are made in the main codebase and arrive with the next release. If you found the cause of a bug, describe it in an issue and you will be credited in the changelog.

## Your own version

The code is AGPL-3.0, so you can fork it, change it and run your own build. Build steps are in the [README](README.md#-development).

## Checks

```bash
corepack yarn workspace @metheus/common run test
corepack yarn workspace @metheus/extension run test
corepack yarn run eslint common extension/src
```
