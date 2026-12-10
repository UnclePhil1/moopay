/**
 * Where the moopit browser code finds its server routes.
 * MOOPIT_API_URL is read at build time (build.js); the default is moopay's own origin, so no key and no cross-origin call is needed.
 * The CoinGecko key lives only on the server and is never part of this bundle.
 */
declare const __MOOPIT_API_BASE__: string;
export const MOOPIT_API_BASE: string = (typeof __MOOPIT_API_BASE__ === "string" && __MOOPIT_API_BASE__) || "/moopit/api";
export const moopitApi = (path: string): string => `${MOOPIT_API_BASE.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
