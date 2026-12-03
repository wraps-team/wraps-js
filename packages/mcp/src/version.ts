import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Injected at build time by tsup `define`. Undefined when the sources run directly (vitest). */
declare const __PKG_VERSION__: string | undefined;

let cached: string | undefined;

/**
 * The version of `@wraps.dev/mcp`. The build injects it, so a bundle that copies this code
 * into another app does not look for a `package.json` next to itself. Without the injection
 * (running the sources) it reads `../package.json`, and falls back to `0.0.0`.
 */
export function packageVersion(): string {
  if (typeof __PKG_VERSION__ === 'string') {
    return __PKG_VERSION__;
  }
  if (cached === undefined) {
    try {
      const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: unknown };
      cached = typeof pkg.version === 'string' ? pkg.version : '0.0.0';
    } catch {
      cached = '0.0.0';
    }
  }
  return cached;
}
