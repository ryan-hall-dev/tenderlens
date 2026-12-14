// @ts-check
import javascript from "@eslint/js";
import globals from "globals";

/**
 * Typecheck runs with checkJs off (see jsconfig.json): with it on, tsc also checks the
 * frozen runtime that site code imports and reports ~1,800 errors we may not fix.
 * Every project file therefore opts in with `// @ts-check`, and this rule makes sure
 * none is silently left out of the typecheck.
 */
const TS_CHECK_DIRECTIVE = "// @ts-check";

/** @type {import("eslint").Rule.RuleModule} */
const requireTsCheckRule = {
  meta: {
    type: "problem",
    docs: { description: `Require "${TS_CHECK_DIRECTIVE}" as the first line (after an optional shebang).` },
    schema: [],
  },
  create(context) {
    return {
      Program(programNode) {
        const sourceLines = context.sourceCode.getText().split(/\r?\n/);
        const firstCodeLine = sourceLines[0]?.startsWith("#!") ? sourceLines[1] : sourceLines[0];
        if (firstCodeLine?.trim() !== TS_CHECK_DIRECTIVE) {
          context.report({
            node: programNode,
            message: `Start the file with "${TS_CHECK_DIRECTIVE}" so "npm run typecheck" covers it.`,
          });
        }
      },
    };
  },
};

export default [
  {
    ignores: [
      "node_modules/",
      "vendor/",
      "sites/tenderlens/js/vendor/",
      "**/runtime/",
      "dist/",
      "spikes/",
      "test-results/",
      "playwright-report/",
      ".wrangler/",
      "proxy/.wrangler/",
    ],
  },
  javascript.configs.recommended,
  {
    files: ["**/*.js", "**/*.mjs"],
    plugins: { tenderlens: { rules: { "require-ts-check": requireTsCheckRule } } },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals["shared-node-browser"],
    },
    rules: {
      "tenderlens/require-ts-check": "error",
      "no-unused-vars": ["error", { args: "after-used", argsIgnorePattern: "^_", caughtErrors: "all" }],
      eqeqeq: ["error", "always"],
      "no-var": "error",
      "prefer-const": "error",
    },
  },
  {
    // Site test suites start from the vendored template (templates/tests/), which has no
    // "// @ts-check" header; they are not typechecked.
    files: ["sites/**/tests/**/*.mjs", "sites/**/tests/**/*.js"],
    rules: { "tenderlens/require-ts-check": "off" },
  },
  {
    files: ["sites/**/*.js", "sites/**/*.mjs"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["proxy/src/**/*.js"],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: [
      "scripts/**/*.mjs",
      "tests/**/*.mjs",
      "tests/**/*.js",
      "proxy/test/**/*.mjs",
      "sites/**/tests/**/*.mjs",
      "*.config.js",
    ],
    languageOptions: { globals: globals.node },
  },
];
