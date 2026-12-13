import { describe, expect, it } from "vitest";

import { clearAssistantBrowserData } from "@/lib/assistant/browser-data";

describe("assistant browser data on sign-out", () => {
  it("removes saved chats, the model key and consent from both storages, and nothing else", () => {
    localStorage.setItem("saker.assistant.threads.v1.owner-a", "[]");
    localStorage.setItem("saker.assistant.settings.v1", "{}");
    sessionStorage.setItem("saker.assistant.consent.v1", "{}");
    localStorage.setItem("saker.platform.sidebar", "1");
    clearAssistantBrowserData();
    expect(localStorage.getItem("saker.assistant.threads.v1.owner-a")).toBeNull();
    expect(localStorage.getItem("saker.assistant.settings.v1")).toBeNull();
    expect(sessionStorage.getItem("saker.assistant.consent.v1")).toBeNull();
    expect(localStorage.getItem("saker.platform.sidebar")).toBe("1");
  });
});
