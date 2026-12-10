export const isFirefoxBuild = import.meta.env.BROWSER === 'firefox';

/** Development builds may talk to the configured local web app (never to other localhost pages). */
export const allowLocalCardChannel = (): boolean => import.meta.env.DEV === true;
