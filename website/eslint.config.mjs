import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

// Rules that describe a backlog in existing code. They report as warnings so
// the count is visible; errors are reserved for rules the code already meets.
const backlog = {
  "@typescript-eslint/no-explicit-any": "warn",
  "react-hooks/set-state-in-effect": "warn",
  "react-hooks/static-components": "warn",
  "react-hooks/refs": "warn",
  "react-hooks/purity": "warn",
  "react-hooks/immutability": "warn",
  "react-hooks/use-memo": "warn",
};

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  {
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
    rules: {
      ...backlog,
      // Quotes and apostrophes in JSX text are fine.
      "react/no-unescaped-entities": "off",
      // Plain <img> is deliberate here: next/image adds an inline style that
      // the CSP blocks. Use components/ResponsiveImage for optimized images.
      "@next/next/no-img-element": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    // The CSP blocks authored style attributes in server HTML outside the
    // Builder, so an inline style silently does nothing there. Use classes,
    // SVG attributes, or components/ui/ProgressFill for a dynamic width.
    files: ["app/**/*.tsx", "components/**/*.tsx", "site-pages/**/*.tsx", "lib/**/*.tsx"],
    // An opengraph-image is drawn as a picture on the server, from inline styles only.
    ignores: ["app/builder/**", "app/**/opengraph-image.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='style']",
          message: "The CSP blocks inline style attributes outside the Builder. Use classes, SVG attributes, or ProgressFill.",
        },
      ],
    },
  },
  {
    // The service-role client bypasses row-level security. Admin reads get it
    // from lib/admin/client.ts, which checks the caller first; the few other
    // users are listed here so a new one is a deliberate decision.
    files: ["app/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}", "builder/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "site-pages/**/*.{ts,tsx}"],
    ignores: [
      "lib/supabase/admin.ts",
      "lib/admin/client.ts",
      "lib/admin/mutate.ts",
      "lib/account-deletion/**",
      "lib/auth/email-ownership.ts",
      "lib/share/shared-event.ts",
      "app/api/ops/**",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/lib/supabase/admin",
              message: "Use createGuardedAdminClient from lib/admin/client.ts, or add this file to the allowlist in eslint.config.mjs on purpose.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["tests/**/*.{ts,tsx,mjs}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@next/next/no-assign-module-variable": "off",
      "react-hooks/rules-of-hooks": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Not this project's source: a vendored client, local worktrees of other
    // checkouts, and generated output.
    "vendor/**",
    ".claude/**",
    ".reliability-api/**",
    "test-results/**",
    "playwright-report/**",
    "public/**",
  ]),
]);
