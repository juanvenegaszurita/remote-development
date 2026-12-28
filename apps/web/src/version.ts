/** What the server calls a build that has no version (`npm run dev`, tests). */
export const DEV_VERSION = 'dev';

/** The version of this PWA: the number of its package.json, put in by the build (F36). */
export const WEB_VERSION: string =
  typeof __WEB_VERSION__ === 'string' && __WEB_VERSION__ !== '' ? __WEB_VERSION__ : DEV_VERSION;
