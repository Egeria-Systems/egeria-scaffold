# @egeria-systems/standards

## 0.3.0

### Minor Changes

- 8a438ee: Add an opt-in Cloudflare isolation configuration array that checks static provider and adapter imports across the generated application layers. Preserve the existing single-object configuration.
- 5f951cb: Add an opt-in ESLint configuration for generated app provider imports and a TypeScript check for protected public signatures that expose Cloudflare environment or Drizzle SQL types.

### Patch Changes

- e8f21f3: Update the packaged TypeScript ESLint configuration dependency to 8.70.0.

## 0.2.0

### Minor Changes

- 71059ac: Add a flat ESLint config that rejects static user-visible JSX, relevant attribute, and Next.js metadata copy outside validated content or localization sources.

## 0.1.0

### Minor Changes

- aa4b421: Establish the initial public package APIs, including strict type-aware ESLint configuration, and release safeguards.
