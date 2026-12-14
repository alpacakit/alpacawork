import { defineLazyModule } from "@/lib/lazy-module";

/** UI-free lazy handle for automation runtime schemas and response adapters. */
export const automationRuntimeModule = defineLazyModule(() => import("./runtime"));
