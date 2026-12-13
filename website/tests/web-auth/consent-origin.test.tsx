import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import ConsentOrigin from "@/app/oauth/consent/consent-origin";

const base = { family: "ChatGPT", clientName: "Saker", host: "chatgpt.com", returnsTo: "chatgpt.com/connector_platform_oauth_redirect" };

describe("consent screen: who is asking", () => {
  it("tells every hosted request when to refuse, without an alarm for the standard connector", () => {
    render(<ConsentOrigin {...base} trust="standard" />);
    expect(screen.getByText(/Saker cannot\s+verify who made this one/)).toBeInTheDocument();
    expect(screen.getByText(/choose Deny/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("warns when the answer would go somewhere a third-party tool uses", () => {
    render(<ConsentOrigin {...base} clientName="Official Saker Coach" returnsTo="chatgpt.com/aip/g-abc/oauth/callback" trust="nonstandard" />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This is not ChatGPT’s standard connector");
    expect(alert).toHaveTextContent("chatgpt.com/aip/g-abc/oauth/callback");
    expect(alert).toHaveTextContent("Saker has not reviewed it");
  });

  it("describes a local client as an app on this computer", () => {
    render(<ConsentOrigin {...base} host="localhost" returnsTo="localhost:33418/callback" trust="local" />);
    expect(screen.getByText(/an app running on this computer/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
