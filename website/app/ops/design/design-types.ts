export type DesignMode = "device" | "snippet";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LoadedDesignImage {
  fileName: string;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  objectUrl: string;
  image: HTMLImageElement;
}

export interface DeviceBackgroundPreset {
  id: string;
  label: string;
  kind: "solid" | "gradient" | "grid";
  colors: [string, string?];
}

export interface DeviceMockupPreset {
  id: string;
  label: string;
  outputWidth: number;
  outputHeight: number;
  deviceWidth: number;
  deviceHeight: number;
  deviceRadius: number;
  outerShadowBlur: number;
  outerShadowColor: string;
  borderWidth: number;
  innerInset: number;
  topBarHeight: number;
  backgroundId: string;
}

export interface ProductSnippetPreset {
  id: string;
  label: string;
  outputWidth: number;
  outputHeight: number;
  aspectWidth: number;
  aspectHeight: number;
  defaultPadding: number;
  maxPadding: number;
  defaultCornerRadius: number;
  maxCornerRadius: number;
  defaultShadow: boolean;
}

export interface DeviceMockupState {
  presetId: string;
  backgroundId: string;
  scale: number;
  offsetX: number;
  offsetY: number;
  showBorder: boolean;
  showTopBar: boolean;
  captionText: string;
  captionSize: number;
  captionOffsetY: number;
}

export interface ProductSnippetState {
  presetId: string;
  scale: number;
  offsetX: number;
  offsetY: number;
  padding: number;
  cornerRadius: number;
  shadow: boolean;
  captionText: string;
  captionSize: number;
  captionOffsetY: number;
}
