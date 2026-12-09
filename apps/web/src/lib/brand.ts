/**
 * The product name, injected by the Vite build from `service.name` in
 * apps/api/src/config/model.config.json (see apps/web/vite.config.ts).
 * It is not written by hand anywhere in the web app.
 */
declare const __BRAND_NAME__: string;

export const BRAND_NAME: string = __BRAND_NAME__;
