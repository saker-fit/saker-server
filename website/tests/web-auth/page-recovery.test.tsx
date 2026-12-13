import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ErrorPage from "@/app/error";
it("offers page recovery without exposing private error details", () => {
  const reset = vi.fn();
  render(<ErrorPage error={new Error("PRIVATE provider/token/data fixture")} reset={reset} />);
  expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledTimes(1);
});
