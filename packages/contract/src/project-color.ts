/**
 * A project's colour when it is made: the screen offers it first, and the server gives it to a project made without one
 * (`task new --kind project` with no --color), so projects made either way stay apart.
 */

/** The often-used colours offered first (eight, at their dark-theme depth), in the order a new project takes them. */
export const MARK_SWATCHES = [
  { key: "navy", color: "#39659b" }, { key: "lime", color: "#b6b857" }, { key: "brown", color: "#8e5224" },
  { key: "violet", color: "#d597de" }, { key: "green", color: "#337344" }, { key: "indigo", color: "#84b2fd" },
  { key: "grape", color: "#715391" }, { key: "teal", color: "#31c8c9" },
] as const;

/** OKLab of a `#rrggbb` colour, to measure how far apart two colours look. */
function oklab(color: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/**
 * A new project's colour: the often-used colour farthest from every colour the projects already have (the nearest one
 * the farthest away); the first in order on a tie, so the first project takes navy.
 */
export function newProjectColor(used: readonly string[]): string {
  let best: string = MARK_SWATCHES[0].color, room = -1;
  if (!used.length) return best;
  const others = used.map(oklab);
  for (const { color } of MARK_SWATCHES) {
    const left = oklab(color);
    let nearest = Infinity;
    for (const other of others) {
      // A hole in a sparse list counts as no colour at all: the minimum turns NaN and that swatch is never taken.
      nearest = Math.min(nearest, other ? Math.hypot(left[0] - other[0], left[1] - other[1], left[2] - other[2]) : NaN);
    }
    if (nearest > room + 1e-9) { best = color; room = nearest; }
  }
  return best;
}
