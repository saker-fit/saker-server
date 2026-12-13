import type {
  DeviceBackgroundPreset,
  DeviceMockupPreset,
  DeviceMockupState,
  ProductSnippetPreset,
  ProductSnippetState,
} from "@/app/ops/design/design-types";

export const DESIGN_INPUT_ACCEPT = ".png,.jpg,.jpeg,.webp";

export const deviceBackgroundPresets: DeviceBackgroundPreset[] = [
  {
    id: "oled-black",
    label: "OLED Black",
    kind: "solid",
    colors: ["#000000"],
  },
  {
    id: "studio-dark",
    label: "Studio Dark",
    kind: "gradient",
    colors: ["#030712", "#1e293b"],
  },
  {
    id: "soft-light",
    label: "Soft Light",
    kind: "gradient",
    colors: ["#f8fafc", "#dbeafe"],
  },
  {
    id: "blue-grid",
    label: "Blue Grid",
    kind: "grid",
    colors: ["#08111f", "#183a6b"],
  },
];

export const deviceMockupPresets: DeviceMockupPreset[] = [
  {
    id: "phone-portrait-clean",
    label: "Phone Portrait Clean",
    outputWidth: 1400,
    outputHeight: 1600,
    deviceWidth: 820,
    deviceHeight: 1460,
    deviceRadius: 104,
    outerShadowBlur: 84,
    outerShadowColor: "rgba(15, 23, 42, 0.32)",
    borderWidth: 18,
    innerInset: 18,
    topBarHeight: 82,
    backgroundId: "studio-dark",
  },
  {
    id: "phone-portrait-hero",
    label: "Phone Portrait Hero",
    outputWidth: 1600,
    outputHeight: 1800,
    deviceWidth: 900,
    deviceHeight: 1560,
    deviceRadius: 118,
    outerShadowBlur: 112,
    outerShadowColor: "rgba(14, 116, 240, 0.24)",
    borderWidth: 20,
    innerInset: 22,
    topBarHeight: 92,
    backgroundId: "blue-grid",
  },
];

export const productSnippetPresets: ProductSnippetPreset[] = [
  {
    id: "website-square-1-1",
    label: "Website Square 1:1",
    outputWidth: 1400,
    outputHeight: 1400,
    aspectWidth: 1,
    aspectHeight: 1,
    defaultPadding: 56,
    maxPadding: 180,
    defaultCornerRadius: 32,
    maxCornerRadius: 72,
    defaultShadow: true,
  },
  {
    id: "website-wide-16-9",
    label: "Website Wide 16:9",
    outputWidth: 1600,
    outputHeight: 900,
    aspectWidth: 16,
    aspectHeight: 9,
    defaultPadding: 56,
    maxPadding: 160,
    defaultCornerRadius: 28,
    maxCornerRadius: 64,
    defaultShadow: true,
  },
  {
    id: "website-panorama-21-9",
    label: "Website Panorama 21:9",
    outputWidth: 2100,
    outputHeight: 900,
    aspectWidth: 21,
    aspectHeight: 9,
    defaultPadding: 56,
    maxPadding: 140,
    defaultCornerRadius: 28,
    maxCornerRadius: 64,
    defaultShadow: true,
  },
];

export const DEVICE_SCALE_MIN = 1;
export const DEVICE_SCALE_MAX = 2.4;
export const DEVICE_SCALE_STEP = 0.01;

export const SNIPPET_SCALE_MIN = 1;
export const SNIPPET_SCALE_MAX = 4;
export const SNIPPET_SCALE_STEP = 0.01;

export const CAPTION_SIZE_MIN = 20;
export const CAPTION_SIZE_MAX = 84;
export const CAPTION_SIZE_STEP = 1;
export const CAPTION_OFFSET_MIN = -24;
export const CAPTION_OFFSET_MAX = 180;
export const CAPTION_OFFSET_STEP = 1;

export function getDeviceMockupPreset(id: string) {
  return (
    deviceMockupPresets.find((preset) => preset.id === id) ?? deviceMockupPresets[0]
  );
}

export function getDeviceBackgroundPreset(id: string) {
  return (
    deviceBackgroundPresets.find((preset) => preset.id === id) ?? deviceBackgroundPresets[0]
  );
}

export function getProductSnippetPreset(id: string) {
  return (
    productSnippetPresets.find((preset) => preset.id === id) ?? productSnippetPresets[0]
  );
}

export function createDefaultDeviceMockupState(
  presetId = deviceMockupPresets[0].id,
): DeviceMockupState {
  const preset = getDeviceMockupPreset(presetId);

  return {
    presetId: preset.id,
    backgroundId: preset.backgroundId,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    showBorder: true,
    showTopBar: true,
    captionText: "",
    captionSize: 42,
    captionOffsetY: 24,
  };
}

export function createDefaultProductSnippetState(
  presetId = productSnippetPresets[0].id,
): ProductSnippetState {
  const preset = getProductSnippetPreset(presetId);

  return {
    presetId: preset.id,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    padding: preset.defaultPadding,
    cornerRadius: preset.defaultCornerRadius,
    shadow: preset.defaultShadow,
    captionText: "",
    captionSize: 42,
    captionOffsetY: 24,
  };
}
