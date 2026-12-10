import { PlayMode } from '@metheus/common';

interface AutoPauseStartInput {
    enabled: boolean;
    alreadyApplied: boolean;
    playMode: PlayMode;
    subtitleCount: number;
}

/**
 * Decides whether a video should begin with auto-pause on. It applies once per binding, only when the
 * user opted in, the video is still in normal mode and there are subtitles to pause on.
 */
export const shouldStartWithAutoPause = ({ enabled, alreadyApplied, playMode, subtitleCount }: AutoPauseStartInput) =>
    enabled && !alreadyApplied && playMode === PlayMode.normal && subtitleCount > 0;
