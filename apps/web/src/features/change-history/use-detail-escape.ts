import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";

/**
 * Escape gives an opened change's place back to its list, where the two take turns in one place: before it closes the
 * tab they stand in, after it takes a maximized column back.
 */
export function useDetailEscape(open: boolean, back: () => void) {
  useEscapeLayer(open, ESCAPE_LAYER.coordinator - 3, (event) => {
    if (event.target instanceof Element && event.target.closest("[data-one-input-area]")) return false;
    back();
    return true;
  });
}
