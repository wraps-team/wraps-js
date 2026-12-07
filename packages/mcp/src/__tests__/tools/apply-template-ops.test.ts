import { describe, expect, it } from 'vitest';
import { registerApplyTemplateOps } from '../../tools/apply-template-ops.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const ID = '11111111-2222-4333-8444-555555555555';
const OPS = [{ op: 'setText', id: '0.0#bbbbbb', text: 'Hi' }];

const STAGED = {
  seq: 7,
  turnId: 'turn_1',
  committed: false,
  bundleHash: 'h_2',
  diffs: [{ path: 'welcome.tsx', patch: '@@ -1 +1 @@' }],
  stale: false,
};

describe('apply_template_ops', () => {
  it('POSTs bundleHash, ops and turnId, and stages by default (no commit key sent)', async () => {
    const api = mockApi([{ method: 'POST', path: `/v1/templates/${ID}/ops`, body: STAGED }]);
    const client = await connectTool(
      registerApplyTemplateOps,
      makeApiConfig({ writeEnabled: true })
    );

    const result = await client.callTool({
      name: 'apply_template_ops',
      arguments: { id: ID, bundleHash: 'h_1', ops: OPS, turnId: 'turn_1' },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ seq: 7, committed: false, bundleHash: 'h_2' });
    expect((result.content as { text: string }[])[0].text).toContain('staged as a pending draft');
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].method).toBe('POST');
    expect(api.calls[0].path).toBe(`/v1/templates/${ID}/ops`);
    expect(api.calls[0].body).toEqual({
      bundleHash: 'h_1',
      ops: OPS,
      turnId: 'turn_1',
      client: 'mcp:test-client',
    });
  });

  it('forwards commit: true', async () => {
    const api = mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/ops`,
        body: { ...STAGED, committed: true, turnId: null },
      },
    ]);
    const client = await connectTool(
      registerApplyTemplateOps,
      makeApiConfig({ writeEnabled: true })
    );

    const result = await client.callTool({
      name: 'apply_template_ops',
      arguments: { id: ID, bundleHash: 'h_1', ops: OPS, commit: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ committed: true, turnId: null });
    expect((api.calls[0].body as { commit: boolean }).commit).toBe(true);
  });

  it('passes a 409 through as a tool error that tells the agent to re-read the tree', async () => {
    mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/ops`,
        status: 409,
        body: {
          error: 'conflict',
          reason: 'bundleHash',
          message: 'bundleHash is stale: re-read the tree and retry',
          currentBundleHash: 'h_9',
        },
      },
    ]);
    const client = await connectTool(
      registerApplyTemplateOps,
      makeApiConfig({ writeEnabled: true })
    );

    const result = await client.callTool({
      name: 'apply_template_ops',
      arguments: { id: ID, bundleHash: 'h_1', ops: OPS },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toContain('Conflict');
    expect(text).toContain('bundleHash is stale: re-read the tree and retry');
  });

  it('refuses when writes are disabled and sends no request', async () => {
    const api = mockApi([]);
    const client = await connectTool(
      registerApplyTemplateOps,
      makeApiConfig({ writeEnabled: false })
    );

    const result = await client.callTool({
      name: 'apply_template_ops',
      arguments: { id: ID, bundleHash: 'h_1', ops: OPS },
    });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain('WRAPS_WRITE_ENABLED=true');
    expect(api.calls).toHaveLength(0);
  });

  it('rejects an empty ops list before any request', async () => {
    const api = mockApi([]);
    const client = await connectTool(
      registerApplyTemplateOps,
      makeApiConfig({ writeEnabled: true })
    );

    const result = await client.callTool({
      name: 'apply_template_ops',
      arguments: { id: ID, bundleHash: 'h_1', ops: [] },
    });

    expect(result.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });
});
