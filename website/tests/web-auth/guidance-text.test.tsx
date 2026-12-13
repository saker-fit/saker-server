import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { GuidanceText } from "@/builder/GuidanceText";

describe("GuidanceText", () => {
  it("renders Markdown and bare HTTPS links as clickable anchors", () => {
    render(
      <GuidanceText text={"Read [mobility notes](https://example.com/mobility) then https://example.com/recovery."} />,
    );

    expect(screen.getByRole("link", { name: "mobility notes" })).toHaveAttribute(
      "href",
      "https://example.com/mobility",
    );
    expect(screen.getByRole("link", { name: "https://example.com/recovery" })).toHaveAttribute(
      "href",
      "https://example.com/recovery",
    );
  });

  it("leaves unsafe schemes as plain text", () => {
    render(
      <GuidanceText text={"[bad](javascript:alert(1)) http://example.com data:text/html,hi ftp://example.com/file"} />,
    );

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText(/\[bad\]\(javascript:alert\(1\)\)/)).toBeInTheDocument();
    expect(screen.getByText(/http:\/\/example.com/)).toBeInTheDocument();
    expect(screen.getByText(/data:text\/html,hi/)).toBeInTheDocument();
    expect(screen.getByText(/ftp:\/\/example.com\/file/)).toBeInTheDocument();
  });
});
