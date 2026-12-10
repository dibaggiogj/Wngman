import js from "@eslint/js";
import tseslint from "typescript-eslint";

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
      "max-lines": [
        "error",
        {
          max: 700,
          skipBlankLines: false,
          skipComments: false
        }
      ],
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
    files: [
      "scripts/build-faa-registry.mjs",
      "src/shared/config/constants.ts",
      "src/shared/config/fleets.ts",
      "src/features/voice-dictation/dictionary.ts"
    ],
    rules: {
      "max-lines": "off"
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
              group: ["@entities/**", "@features/**", "@pages/**", "@app/**", "**/entities/**", "**/features/**", "**/pages/**", "**/app/**"],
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
              group: ["@features/**", "@pages/**", "@app/**", "**/features/**", "**/pages/**", "**/app/**"],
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
              group: ["@app/**", "@pages/**", "@features/**", "@entities/**", "@shared/**", "**/src/**"],
              message: "worker modules must remain isolated from browser src slices."
            }
          ]
        }
      ]
    }
  }
);
