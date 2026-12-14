import { defineLazyModule } from "@/lib/lazy-module";

/** UI-free lazy handle for analysis read codecs and schemas. */
export const analysisCodecsModule = defineLazyModule(() => import("./codecs"));
