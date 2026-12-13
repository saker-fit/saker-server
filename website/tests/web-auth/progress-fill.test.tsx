import { render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ProgressFill from "@/components/ui/ProgressFill";

describe("ProgressFill", () => {
  it("has no style attribute in server HTML, which the CSP would block", () => {
    const html = renderToStaticMarkup(<ProgressFill percent={40} className="h-full" />);
    expect(html).not.toContain("style=");
    expect(html).toContain("w-0");
  });

  it("sets the width once mounted and keeps it between 0 and 100", () => {
    const { container, rerender } = render(<ProgressFill percent={40} />);
    const fill = container.firstChild as HTMLElement;
    expect(fill.style.width).toBe("40%");
    rerender(<ProgressFill percent={140} />);
    expect(fill.style.width).toBe("100%");
    rerender(<ProgressFill percent={-5} />);
    expect(fill.style.width).toBe("0%");
  });
});
