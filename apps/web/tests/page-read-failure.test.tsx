import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { ApiError } from "../src/data/client";
import { applyConnection } from "../src/data/connection";
import { PageReadFailure, type PageRead, type ReadView } from "../src/features/tree/PageReadFailure";

beforeAll(() => startI18n());
// These page lists stand for a page that already has its index, not one still opening.
beforeEach(() => applyConnection({ state: "live", fresh: true, writable: true }));
afterEach(cleanup);

const failedNextPage = (error: Error): PageRead => ({ data: { pages: [] }, hasNextPage: true, isFetchingNextPage: false, isPending: false, isFetching: false,
  isError: true, isFetchNextPageError: true, error, fetchNextPage: vi.fn(async () => {}), refetch: vi.fn(async () => {}) });
const read = { assessment: { kind: "current" } } as unknown as ReadView;
const retry = () => fireEvent.click(screen.getByRole("button"));

test("a next page refused because the list changed is read again from its first page", () => {
  const page = failedNextPage(new ApiError("Page changed", "conflict", "reread"));
  render(<PageReadFailure page={page} read={read} />);
  retry();
  expect(page.refetch).toHaveBeenCalledTimes(1);
  expect(page.fetchNextPage).not.toHaveBeenCalled();
});

test("a next page that failed for another reason asks for that page again", () => {
  const page = failedNextPage(new ApiError("Try later", "unavailable", "later"));
  render(<PageReadFailure page={page} read={read} />);
  retry();
  expect(page.fetchNextPage).toHaveBeenCalledTimes(1);
  expect(page.refetch).not.toHaveBeenCalled();
});

test("a page with invalid server data reports the format problem without asking for input", () => {
  const error = new ApiError("Invalid data", "unavailable", "later", undefined,
    [{ path: "name", code: "invalid_type", message: "Missing name" }], { kind: "validation_error" });
  render(<PageReadFailure page={failedNextPage(error)} read={read} />);
  expect(screen.getByRole("alert").textContent).toContain(i18n.t("read.invalidDataStandalone"));
});
