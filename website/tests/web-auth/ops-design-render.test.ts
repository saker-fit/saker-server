import { describe, expect, it } from "vitest";

import {
  buildExportFilename,
  getDeviceRect,
  getDeviceViewportRect,
  getSnippetContentRect,
  resolveCoveredPlacement,
} from "@/app/ops/design/design-render";
import {
  createDefaultDeviceMockupState,
  createDefaultProductSnippetState,
  getDeviceBackgroundPreset,
  getDeviceMockupPreset,
  getProductSnippetPreset,
} from "@/app/ops/design/design-config";

describe("ops design render helpers", () => {
  it("builds a sanitized png filename from the source screenshot and preset", () => {
    expect(buildExportFilename("Saker Home Screen.PNG", "Phone Portrait Hero")).toBe(
      "saker-home-screen-phone-portrait-hero.png",
    );
  });

  it("clamps covered placement so the frame stays fully filled", () => {
    const placement = resolveCoveredPlacement({
      imageWidth: 1200,
      imageHeight: 2400,
      frameWidth: 600,
      frameHeight: 900,
      scaleMultiplier: 1,
      offsetX: 1000,
      offsetY: -1000,
    });

    expect(placement.offsetX).toBe(0);
    expect(placement.offsetY).toBeLessThanOrEqual(placement.maxOffsetY);
    expect(placement.drawX).toBeLessThanOrEqual(0);
    expect(placement.drawX + placement.drawWidth).toBeGreaterThanOrEqual(600);
    expect(placement.drawY).toBeLessThanOrEqual(0);
    expect(placement.drawY + placement.drawHeight).toBeGreaterThanOrEqual(900);
  });

  it("shrinks the device viewport when the top bar is enabled", () => {
    const preset = getDeviceMockupPreset("phone-portrait-clean");
    const topBarState = createDefaultDeviceMockupState(preset.id);
    const noTopBarState = {
      ...topBarState,
      showTopBar: false,
    };

    const withTopBar = getDeviceViewportRect(preset, topBarState);
    const withoutTopBar = getDeviceViewportRect(preset, noTopBarState);

    expect(withTopBar.height).toBeLessThan(withoutTopBar.height);
    expect(withTopBar.y).toBeGreaterThan(withoutTopBar.y);
  });

  it("moves the device frame down when a caption is present", () => {
    const preset = getDeviceMockupPreset("phone-portrait-clean");
    const state = createDefaultDeviceMockupState(preset.id);
    const withCaption = {
      ...state,
      captionText: "High protein meal plan",
      captionSize: 56,
    };

    const baseRect = getDeviceRect(preset, state);
    const captionRect = getDeviceRect(preset, withCaption);

    expect(captionRect.y).toBeGreaterThan(baseRect.y);
    expect(captionRect.height).toBeLessThanOrEqual(baseRect.height);
  });

  it("moves the device frame further down when caption position increases", () => {
    const preset = getDeviceMockupPreset("phone-portrait-clean");
    const state = createDefaultDeviceMockupState(preset.id);
    const baseCaptionState = {
      ...state,
      captionText: "Program builder walkthrough",
      captionSize: 48,
      captionOffsetY: 0,
    };
    const lowerCaptionState = {
      ...baseCaptionState,
      captionOffsetY: 72,
    };

    const baseCaptionRect = getDeviceRect(preset, baseCaptionState);
    const lowerCaptionRect = getDeviceRect(preset, lowerCaptionState);

    expect(lowerCaptionRect.y).toBeGreaterThan(baseCaptionRect.y);
  });

  it("exposes the oled black background preset for device mockups", () => {
    expect(getDeviceBackgroundPreset("oled-black")).toMatchObject({
      id: "oled-black",
      label: "OLED Black",
    });
  });

  it("keeps the snippet crop window locked to the preset aspect ratio", () => {
    const preset = getProductSnippetPreset("website-wide-16-9");
    const state = createDefaultProductSnippetState(preset.id);
    const contentRect = getSnippetContentRect(preset, state);

    expect(contentRect.x).toBeGreaterThanOrEqual(state.padding);
    expect(contentRect.y).toBeGreaterThanOrEqual(state.padding);
    expect(contentRect.width / contentRect.height).toBeCloseTo(
      preset.aspectWidth / preset.aspectHeight,
      2,
    );
  });

  it("pushes the snippet crop below the caption band", () => {
    const preset = getProductSnippetPreset("website-wide-16-9");
    const baseState = createDefaultProductSnippetState(preset.id);
    const captionState = {
      ...baseState,
      captionText: "3 day split overview",
      captionSize: 52,
    };

    const withoutCaption = getSnippetContentRect(preset, baseState);
    const withCaption = getSnippetContentRect(preset, captionState);

    expect(withCaption.y).toBeGreaterThan(withoutCaption.y);
    expect(withCaption.height).toBeLessThan(withoutCaption.height);
  });

  it("moves the snippet crop lower when caption position increases", () => {
    const preset = getProductSnippetPreset("website-wide-16-9");
    const state = createDefaultProductSnippetState(preset.id);
    const baseCaptionState = {
      ...state,
      captionText: "Lift log detail",
      captionSize: 48,
      captionOffsetY: 0,
    };
    const lowerCaptionState = {
      ...baseCaptionState,
      captionOffsetY: 72,
    };

    const baseCaptionRect = getSnippetContentRect(preset, baseCaptionState);
    const lowerCaptionRect = getSnippetContentRect(preset, lowerCaptionState);

    expect(lowerCaptionRect.y).toBeGreaterThan(baseCaptionRect.y);
  });

  it("includes the square snippet preset with caption defaults", () => {
    const preset = getProductSnippetPreset("website-square-1-1");
    const state = createDefaultProductSnippetState(preset.id);

    expect(preset.aspectWidth).toBe(1);
    expect(preset.aspectHeight).toBe(1);
    expect(state.captionText).toBe("");
    expect(state.captionSize).toBeGreaterThan(0);
    expect(state.captionOffsetY).toBeGreaterThanOrEqual(0);
  });
});
