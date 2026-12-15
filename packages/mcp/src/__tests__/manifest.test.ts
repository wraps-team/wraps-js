import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerAllTools } from '../tools/index.ts';
import { connectTool, makeApiConfig } from './helpers/mock-api.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../../mcpb-manifest.json', import.meta.url), 'utf8')
) as { tools: { name: string; description: string }[] };

/** Every tool name the server registers under one configuration, read from `tools/list`. */
async function registeredTools(
  overrides: Parameters<typeof makeApiConfig>[0],
  env: Record<string, string> = {}
): Promise<string[]> {
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }
  const client = await connectTool(registerAllTools, makeApiConfig(overrides));
  try {
    const { tools } = await client.listTools();
    return tools.map((tool) => tool.name);
  } finally {
    await client.close();
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('mcpb-manifest.json tools', () => {
  it('lists exactly the tools the server can register, in any mode', async () => {
    const registered = new Set<string>([
      // Direct AWS tools only, no Wraps credential.
      ...(await registeredTools({ api: null })),
      // API tools, stdio, not enforced (agent approval and lifecycle tools register here).
      ...(await registeredTools({})),
      // Enforced mode (check_send_status registers, the agent write tools do not).
      ...(await registeredTools({ enforcedMode: true, agentId: 'agent', enforcerFunction: 'fn' })),
      // Template editor tools, behind WRAPS_MCP_EDITOR_TOOLS.
      ...(await registeredTools({}, { WRAPS_MCP_EDITOR_TOOLS: '1' })),
    ]);
    const listed = manifest.tools.map((tool) => tool.name);

    expect(new Set(listed).size, 'manifest lists a tool twice').toBe(listed.length);
    expect(
      [...registered].filter((name) => !listed.includes(name)).sort(),
      'registered but missing from mcpb-manifest.json'
    ).toEqual([]);
    expect(
      listed.filter((name) => !registered.has(name)).sort(),
      'in mcpb-manifest.json but never registered'
    ).toEqual([]);
  });

  it('gives every tool a description', () => {
    for (const tool of manifest.tools) {
      expect(tool.description.trim(), tool.name).not.toBe('');
    }
  });
});
