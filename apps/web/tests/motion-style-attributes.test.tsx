import { expect, test } from "vitest";
import { extractStyleAttributes } from "../dev/motion-style-attributes";

test("extracts attribute selectors and attr() references while ignoring escapes, comments, and strings", () => {
  const css = `
    /* [data-in-comment] attr(data-comment-attr) */
    [data-picked], button[aria-expanded="true"][DISABLED] {
      content: "[data-in-string] attr(data-string-attr)";
      min-width: attr(data-Floor px);
    }
    @layer utilities {
      @media (max-width: 600px) {
        .\\[overflow-wrap\\:anywhere\\] { overflow-wrap: anywhere; }
        .\\[\\&\\>\\[data-attachments\\]\\]\\:pb-3 > [data-attachments] { padding-bottom: 0.75rem; }
        .card:has([data-unread]):not([inert]) {
          &[data-nested] { color: attr(data-tone); }
        }
      }
    }
    @supports selector([data-ignored-in-at-rule]) {
      .grid { grid-template-columns: [col-start] 1fr [col-end]; }
    }
  `;

  expect(extractStyleAttributes(css)).toEqual([
    "aria-expanded",
    "data-attachments",
    "data-floor",
    "data-nested",
    "data-picked",
    "data-tone",
    "data-unread",
    "disabled",
    "inert",
  ]);
});
