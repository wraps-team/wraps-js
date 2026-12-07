import { describe, expect, it } from 'vitest';
import { registerGetTemplateTree } from '../../tools/get-template-tree.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const ID = '11111111-2222-4333-8444-555555555555';

const TREE = {
  bundleHash: 'h_1',
  entry: 'welcome.tsx',
  codeOnly: false,
  codeOnlyReasons: [],
  codeNodes: [{ id: '0.1#c0ffee', reason: 'expression' }],
  issues: [],
  rootId: '0#aaaaaa',
  nodes: [
    { id: '0#aaaaaa', kind: 'element', range: [0, 40], tag: 'Html', childIds: ['0.0#bbbbbb'] },
    { id: '0.0#bbbbbb', kind: 'text', range: [10, 20], value: 'Hello', childIds: [] },
  ],
};

describe('get_template_tree', () => {
  it('GETs the tree and returns it flat, without a turnId query when none is given', async () => {
    const api = mockApi([{ method: 'GET', path: `/v1/templates/${ID}/tree`, body: TREE }]);
    const client = await connectTool(registerGetTemplateTree, makeApiConfig());

    const result = await client.callTool({ name: 'get_template_tree', arguments: { id: ID } });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      bundleHash: 'h_1',
      rootId: '0#aaaaaa',
      nodes: [{ id: '0#aaaaaa', tag: 'Html', childIds: ['0.0#bbbbbb'] }, { value: 'Hello' }],
    });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].method).toBe('GET');
    expect(api.calls[0].query).toEqual({});
    expect(api.calls[0].body).toBeUndefined();
  });

  it('forwards turnId as a query parameter', async () => {
    const api = mockApi([
      { method: 'GET', path: `/v1/templates/${ID}/tree`, query: { turnId: 'turn_1' }, body: TREE },
    ]);
    const client = await connectTool(registerGetTemplateTree, makeApiConfig());

    await client.callTool({ name: 'get_template_tree', arguments: { id: ID, turnId: 'turn_1' } });

    expect(api.calls[0].query).toEqual({ turnId: 'turn_1' });
  });

  it('returns an unparseable template as a tree with no root and a null bundleHash', async () => {
    mockApi([
      {
        method: 'GET',
        path: `/v1/templates/${ID}/tree`,
        body: {
          bundleHash: null,
          entry: 'welcome.tsx',
          codeOnly: false,
          codeOnlyReasons: [],
          codeNodes: [],
          rootId: null,
          nodes: [],
          issues: [{ at: 'module', message: 'syntax error' }],
        },
      },
    ]);
    const client = await connectTool(registerGetTemplateTree, makeApiConfig());

    const result = await client.callTool({ name: 'get_template_tree', arguments: { id: ID } });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ bundleHash: null, rootId: null, nodes: [] });
  });

  it('passes an API 422 (unsupported template) through as a tool error', async () => {
    mockApi([
      {
        method: 'GET',
        path: `/v1/templates/${ID}/tree`,
        status: 422,
        body: { error: 'unsupported_template', message: 'SMS templates cannot be edited with ops' },
      },
    ]);
    const client = await connectTool(registerGetTemplateTree, makeApiConfig());

    const result = await client.callTool({ name: 'get_template_tree', arguments: { id: ID } });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain('unsupported_template');
  });
});
