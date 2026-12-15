import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiToolServer } from '../api-tools.ts';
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

/**
 * Names the hosted server registers (`createApiToolServer`). The manifest describes the stdio
 * bundle, so hosted mode is left out of the union on purpose. It must still be a subset of it,
 * so a tool registered only under `hosted` forces a decision about the manifest.
 */
async function hostedTools(): Promise<string[]> {
  const server = createApiToolServer({
    token: 'test-token-not-real',
    tokenType: 'api-key',
    apiBase: 'https://api.wraps.test',
    source: 'hosted',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    return tools.map((tool) => tool.name);
  } finally {
    await client.close();
  }
}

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

  it('covers every tool the hosted server registers', async () => {
    const listed = new Set(manifest.tools.map((tool) => tool.name));
    expect((await hostedTools()).filter((name) => !listed.has(name)).sort()).toEqual([]);
  });

  it('gives every tool a description', () => {
    for (const tool of manifest.tools) {
      expect(tool.description.trim(), tool.name).not.toBe('');
    }
  });
});
