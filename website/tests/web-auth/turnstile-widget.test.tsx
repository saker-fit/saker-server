import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import TurnstileWidget from "@/components/auth/TurnstileWidget";

function installTurnstile() {
  const api = {
    render: vi.fn((_container: HTMLElement, _options: unknown) => `widget-${api.render.mock.calls.length}`),
    remove: vi.fn(),
  };
  window.turnstile = api;
  return api;
}

afterEach(() => {
  delete window.turnstile;
});

describe("Turnstile widget", () => {
  it("renders a fresh check after every server-action submission, even with the same result", async () => {
    const turnstile = installTurnstile();
    const action = vi.fn(async (_formData: FormData) => {});
    render(
      <form action={action}>
        <TurnstileWidget />
        <button type="submit">Sign in</button>
      </form>,
    );
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
    expect(turnstile.render.mock.calls[0]?.[1]).toMatchObject({
      sitekey: "0x4AAAAAAF2uej7sER38lh6m",
      "response-field-name": "cf-turnstile-response",
    });

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(2));
    expect(turnstile.remove).toHaveBeenCalledWith("widget-1");

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(3));
  });

  it("renders a fresh check when a client-handled form changes resetKey", async () => {
    const turnstile = installTurnstile();
    const tokens: Array<string | null> = [];
    const { rerender } = render(<TurnstileWidget resetKey={0} onToken={(token) => tokens.push(token)} />);
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));

    const options = turnstile.render.mock.calls[0]?.[1] as { callback: (token: string) => void };
    options.callback("token-1");
    expect(tokens.at(-1)).toBe("token-1");

    rerender(<TurnstileWidget resetKey={1} onToken={(token) => tokens.push(token)} />);
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(2));
    expect(tokens.at(-1)).toBeNull();
  });
});
