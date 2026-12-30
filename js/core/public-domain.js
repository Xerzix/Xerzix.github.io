/**
 * The last year whose published films are in the public domain in the United States: copyright
 * lasts until the end of the 95th year after publication. In 2026 that is 1930.
 * Shared by the browser, the server and scripts/free-sources.mjs. Pure.
 */
export const publicDomainThrough = (now = Date.now()) => new Date(now).getUTCFullYear() - 96;
