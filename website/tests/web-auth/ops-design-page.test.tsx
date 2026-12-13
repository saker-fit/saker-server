import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminPageMock = vi.fn();

vi.mock("next/link", () => ({
  default: ({ href, children, className }: any) =>
    React.createElement("a", { href, className }, children),
}));

vi.mock("@/lib/auth/admin", () => ({
  requireAdminPage: requireAdminPageMock,
}));

vi.mock("@/app/ops/design/DesignWorkspace", () => ({
  default: () => React.createElement("div", { "data-testid": "design-workspace" }, "workspace"),
}));

describe("ops design page", () => {
  beforeEach(() => {
    requireAdminPageMock.mockReset();
    requireAdminPageMock.mockResolvedValue({ id: "admin-user" });
  });

  it("exports noindex metadata", async () => {
    const module = await import("@/app/ops/design/page");

    expect(module.metadata).toMatchObject({
      title: "Ops Design",
      robots: {
        index: false,
        follow: false,
      },
    });
  });

  it("requires admin access and renders the internal workspace", async () => {
    const { default: OpsDesignPage } = await import("@/app/ops/design/page");

    render(await OpsDesignPage());

    expect(requireAdminPageMock).toHaveBeenCalledWith("/ops/design");
    expect(screen.getByRole("heading", { name: "Internal design workspace" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Ops" })).toHaveAttribute("href", "/ops");
    expect(screen.getByTestId("design-workspace")).toBeInTheDocument();
  });
});
