/**
 * The product name, in one place for the web app.
 *
 * The canonical value is `service.name` in apps/api/src/config/model.config.json;
 * `/api/meta` sends it as `service.name` and the UI prefers that. This constant
 * is the fallback before that request returns, and it must match the config file.
 */
export const BRAND_NAME = 'Zephyr';
