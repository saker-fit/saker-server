const VALIDATION_RULES = [
  {
    pattern: /\bdominant-baseline\s*=/i,
    warning: "Unsupported SVG text attribute detected: dominant-baseline.",
  },
  {
    pattern: /\balignment-baseline\s*=/i,
    warning: "Unsupported SVG text attribute detected: alignment-baseline.",
  },
  {
    pattern: /\bbaseline-shift\s*=/i,
    warning: "Unsupported SVG text attribute detected: baseline-shift.",
  },
  {
    pattern:
      /<\?xml-stylesheet\b|<link\b[^>]*stylesheet|@import\s+url\(|href\s*=\s*["'][^"']+\.css(?:["'?])/i,
    warning: "External stylesheet references are not allowed in exported badges.",
  },
  {
    pattern:
      /@font-face|href\s*=\s*["'][^"']+\.(?:woff2?|ttf|otf|eot)(?:["'?])|url\(\s*['"]?(?:https?:)?\/\/[^)]+/i,
    warning: "External font references are not allowed in exported badges.",
  },
];

export function validateGeneratedSvg(svg: string) {
  const warnings: string[] = [];

  for (const rule of VALIDATION_RULES) {
    if (rule.pattern.test(svg)) {
      warnings.push(rule.warning);
    }
  }

  return warnings;
}
