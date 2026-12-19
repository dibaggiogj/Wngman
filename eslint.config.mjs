import js from "@eslint/js";
import tseslint from "typescript-eslint";

const LINE_CAP_EXEMPT_FILES = [
  "**/*.test.ts",
  "**/*.spec.ts",
  "worker/__tests__/**",
  "scripts/build-faa-registry.mjs",
  "src/shared/config/constants.ts",
  "src/shared/config/fleets.ts",
  "src/features/voice-dictation/dictionary.ts"
];

function countNormalizedFileLines(rawText) {
  if (!rawText.length) return 0;
  const normalized = rawText.endsWith("\r\n")
    ? rawText.slice(0, -2)
    : rawText.endsWith("\n")
      ? rawText.slice(0, -1)
      : rawText;
  return normalized.split(/\r?\n/).length;
}

const lineCapPlugin = {
  rules: {
    "max-lines-hard": {
      meta: {
        type: "problem",
        docs: {
          description: "Enforce 1000-line hard ceiling on production .ts and .mjs files."
        },
        schema: [
          {
            type: "object",
            properties: { max: { type: "integer" } },
            additionalProperties: false
          }
        ]
      },
      create(context) {
        const max = (context.options[0] && context.options[0].max) || 1000;
        return {
          "Program:exit"(node) {
            const lineCount = countNormalizedFileLines(context.sourceCode.text);
            if (lineCount > max) {
              context.report({
                node,
                loc: { line: max + 1, column: 0 },
                message: `File has ${lineCount} lines, exceeding the ${max}-line hard ceiling.`
              });
            }
          }
        };
      }
    }
  }
};

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      ".wrangler/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "public/vendor/**",
      "public/faa/**"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,ts}"],
    rules: {
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_"
        }
      ]
    }
  },
  {
    files: ["**/*.{ts,mjs}"],
    ignores: LINE_CAP_EXEMPT_FILES,
    plugins: {
      "line-cap": lineCapPlugin
    },
    rules: {
      "max-lines": [
        "warn",
        {
          max: 650,
          skipBlankLines: false,
          skipComments: false
        }
      ],
      "line-cap/max-lines-hard": [
        "error",
        {
          max: 1000
        }
      ]
    }
  },
  {
    files: ["src/**/*.ts", "worker/**/*.ts"],
    rules: {
      "no-console": "error"
    }
  },
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/consistent-type-imports": [
        "error",
        {
          prefer: "type-imports",
          fixStyle: "inline-type-imports"
        }
      ]
    }
  },
  {
    files: ["scripts/**/*.mjs", "eslint.config.mjs"],
    languageOptions: {
      globals: {
        AbortController: "readonly",
        Buffer: "readonly",
        TextDecoder: "readonly",
        TextEncoder: "readonly",
        URL: "readonly",
        clearTimeout: "readonly",
        console: "readonly",
        crypto: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly"
      }
    }
  },
  {
    files: ["src/shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@entities/**",
                "@features/**",
                "@pages/**",
                "@app/**",
                "**/entities/**",
                "**/features/**",
                "**/pages/**",
                "**/app/**"
              ],
              message: "src/shared cannot import from entities, features, pages, or app."
            }
          ]
        }
      ]
    }
  },
  {
    files: ["src/entities/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@features/**",
                "@pages/**",
                "@app/**",
                "**/features/**",
                "**/pages/**",
                "**/app/**"
              ],
              message: "src/entities can only import from entities or shared."
            }
          ]
        }
      ]
    }
  },
  {
    files: ["src/features/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@pages/**", "@app/**", "**/pages/**", "**/app/**"],
              message: "src/features cannot import from pages or app."
            }
          ]
        }
      ]
    }
  },
  {
    files: ["src/pages/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@app/**", "**/app/**"],
              message: "src/pages cannot import from app."
            }
          ]
        }
      ]
    }
  },
  {
    files: ["worker/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@app/**",
                "@pages/**",
                "@features/**",
                "@entities/**",
                "@shared/**",
                "**/src/**"
              ],
              message: "worker modules must remain isolated from browser src slices."
            }
          ]
        }
      ]
    }
  },
  {
    files: ["worker/**/*.ts"],
    ignores: ["worker/**/*.test.ts", "worker/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression[source.type!='Literal']",
          message:
            "Production worker modules cannot use template, concatenated, or computed dynamic import() specifiers."
        },
        {
          selector:
            "ImportExpression[source.value=/(__tests__|test-do-harness|mock-oidc-idp|node-sqlite-storage)/]",
          message:
            "Production worker modules cannot dynamically import test helpers or worker/__tests__."
        }
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@app/**",
                "@pages/**",
                "@features/**",
                "@entities/**",
                "@shared/**",
                "**/src/**"
              ],
              message: "worker modules must remain isolated from browser src slices."
            },
            {
              group: [
                "**/__tests__/**",
                "./__tests__/**",
                "**/mock-oidc-idp*",
                "./mock-oidc-idp*",
                "**/test-do-harness*",
                "./test-do-harness*",
                "**/node-sqlite-storage*",
                "./node-sqlite-storage*"
              ],
              message: "Production worker modules cannot import test helpers or worker/__tests__."
            }
          ]
        }
      ]
    }
  }
);
