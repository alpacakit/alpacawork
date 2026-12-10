import { config } from "zod";

// The page's Content-Security-Policy refuses eval (apps/backend/src/receiver/web-assets.ts). Unless told not to, zod
// tries `Function("")` once, when its first object schema is built, to learn whether it may compile its parsers, and the
// browser reports that refused try as an issue on every load. The app's modules build schemas as they load, so this is
// an entry of its own that index.html runs before the app's.
config({ jitless: true });
