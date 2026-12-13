import qrcode from "qrcode-generator";

export type QrCodeGeometry = {
  /** Width and height in modules, including the quiet zone. */
  size: number;
  /** One SVG path covering every dark module. */
  path: string;
};

/**
 * QR geometry for rendering as an SVG element (no raw HTML, no inline
 * styles, which the site CSP blocks).
 */
export function qrCodeGeometry(text: string, margin = 4): QrCodeGeometry {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let path = "";
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) path += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  return { size: count + margin * 2, path };
}
