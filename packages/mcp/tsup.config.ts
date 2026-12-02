import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8')
) as {
  version: string;
};

// Both builds inject the package version, so a bundle copied into another app never reads a
// package.json next to itself (see `src/version.ts`).
const shared = {
  format: ['esm' as const],
  splitting: false,
  sourcemap: true,
  treeshake: true,
  minify: false,
  outDir: 'dist',
  external: ['@aws-sdk/*', '@wraps.dev/email', '@modelcontextprotocol/sdk'],
  define: { __PKG_VERSION__: JSON.stringify(version) },
};

export default defineConfig([
  {
    ...shared,
    entry: ['src/index.ts'],
    dts: false,
    clean: false,
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
  {
    ...shared,
    entry: ['src/api-tools.ts'],
    dts: true,
    clean: false,
  },
]);
