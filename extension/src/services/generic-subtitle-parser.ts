import type { GlobalStateProvider } from '@metheus/common/global-state';

export async function genericSubtitleParserOptionsForHost(globalState: GlobalStateProvider, host: string) {
    const { genericSubtitleParser } = await globalState.get(['genericSubtitleParser']);
    const page = genericSubtitleParser?.pages?.[host];
    return {
        parse: page?.parse ?? 'off',
    };
}
