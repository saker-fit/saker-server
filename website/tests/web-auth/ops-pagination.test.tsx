import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, opsPageRange, opsPageHref } from "@/lib/admin/pagination";

it("uses bounded distinct pages and retains selected filters in navigation", () => {
  expect(opsPageRange(1)).toEqual([0, 50]);
  expect(opsPageRange(3)).toEqual([100, 150]);
  for (const invalid of ["0", "-1", "1e6", "x", "1000001", ["2"]]) expect(opsPage(invalid)).toBe(1);
  expect(opsPageHref("/ops/audit", { action: "update event", admin_user_id: "owner", page: "2" }, 3)).toBe("/ops/audit?action=update+event&admin_user_id=owner&page=3");
  render(<OpsPagination path="/ops/audit" params={{ action: "update event" }} page={2} hasMore />);
  expect(screen.getByRole("link", { name: "← Previous" })).toHaveAttribute("href", "/ops/audit?action=update+event&page=1");
  expect(screen.getByRole("link", { name: "Next →" })).toHaveAttribute("href", "/ops/audit?action=update+event&page=3");
});
