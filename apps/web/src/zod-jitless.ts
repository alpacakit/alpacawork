import { config } from "zod";

// The page's Content-Security-Policy refuses eval (apps/backend/src/receiver/web-assets.ts). Unless told not to, zod
// tries `Function("")` once, when its first object schema is built, to learn whether it may compile its parsers, and the
// browser reports that refused try as an issue on every load. The app's modules build schemas as they load, so the
// build puts this module in zod's own chunk (vite.config.ts): every chunk that uses zod imports that chunk, which runs
// before it, setting this as zod loads.
config({ jitless: true });
