/**
 * Word status contract shared with the Metheus web app. The single definition lives in
 * common/contracts (generated copy in the web app); this module only re-exports it.
 */
export { KNOWN_WORD_STATUS, IGNORED_WORD_STATUS, isKnownWordStatus, isLearningWordStatus } from '../contracts/word';
