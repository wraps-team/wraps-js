import { describe, expect, it } from 'vitest';
import { registerListAccountSuppressions } from '../../tools/list-account-suppressions.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

function entry(email: string, reason: 'BOUNCE' | 'COMPLAINT' = 'BOUNCE', awsAccountId = 'acc-1') {
  return {
    email,
    reason,
    lastUpdated: '2026-11-01T10:00:00.000Z',
    awsAccountId,
    region: 'us-east-1',
  };
}

function text(result: { content?: unknown }): string {
  return (result.content as { type: string; text: string }[] | undefined)?.[0]?.text ?? '';
}

describe('list_account_suppressions', () => {
  it('sends every input as a query parameter and returns the page', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/suppressions',
        body: {
          entries: [entry('a@example.com', 'COMPLAINT')],
          hasMore: false,
          deniedAccountIds: [],
          unreachableAccountIds: [],
        },
      },
    ]);
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());

    const result = await client.callTool({
      name: 'list_account_suppressions',
      arguments: { awsAccountId: 'acc-1', reason: 'COMPLAINT', limit: 25, cursor: 'abc.def' },
    });

    expect(result.isError).toBeFalsy();
    expect(api.calls[0]).toMatchObject({
      method: 'GET',
      path: '/v1/suppressions',
      query: { awsAccountId: 'acc-1', reason: 'COMPLAINT', limit: '25', cursor: 'abc.def' },
    });
    expect(result.structuredContent).toEqual({
      entries: [entry('a@example.com', 'COMPLAINT')],
      hasMore: false,
      deniedAccountIds: [],
      unreachableAccountIds: [],
    });
    expect(text(result)).toContain('This is the last page');
    await client.close();
  });

  it('pages: returns nextCursor and the next call passes it back unchanged', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/suppressions',
        body: {
          entries: [entry('a@example.com')],
          nextCursor: 'cur.1',
          hasMore: true,
          deniedAccountIds: [],
          unreachableAccountIds: [],
        },
      },
      {
        method: 'GET',
        path: '/v1/suppressions',
        query: { cursor: 'cur.1' },
        body: {
          entries: [entry('b@example.com')],
          hasMore: false,
          deniedAccountIds: [],
          unreachableAccountIds: [],
        },
      },
    ]);
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());

    const first = await client.callTool({ name: 'list_account_suppressions', arguments: {} });
    expect(first.structuredContent).toMatchObject({ hasMore: true, nextCursor: 'cur.1' });
    expect(text(first)).toContain('cursor=cur.1');
    expect(text(first)).toContain('not proof');

    const second = await client.callTool({
      name: 'list_account_suppressions',
      arguments: { cursor: 'cur.1' },
    });
    expect(second.structuredContent).toMatchObject({ hasMore: false });
    expect(second.structuredContent).not.toHaveProperty('nextCursor');
    expect(api.calls[0]?.query).toEqual({});
    expect(api.calls[1]?.query).toEqual({ cursor: 'cur.1' });
    await client.close();
  });

  it('returns and names the denied and unreachable accounts', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/suppressions',
        body: {
          entries: [],
          hasMore: false,
          deniedAccountIds: ['acc-denied'],
          unreachableAccountIds: ['acc-down'],
        },
      },
    ]);
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());

    const result = await client.callTool({ name: 'list_account_suppressions', arguments: {} });

    expect(result.structuredContent).toMatchObject({
      entries: [],
      deniedAccountIds: ['acc-denied'],
      unreachableAccountIds: ['acc-down'],
    });
    expect(text(result)).toContain('acc-denied');
    expect(text(result)).toContain('acc-down');
    expect(text(result)).toContain('No suppressed addresses on this page');
    await client.close();
  });

  it('rejects a limit above 100 and an unknown reason before any request', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());

    const tooMany = await client.callTool({
      name: 'list_account_suppressions',
      arguments: { limit: 101 },
    });
    const badReason = await client.callTool({
      name: 'list_account_suppressions',
      arguments: { reason: 'SPAM' },
    });

    expect(tooMany.isError).toBe(true);
    expect(badReason.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('surfaces a 400 for a bad cursor and a 404 for an unknown account', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/suppressions',
        query: { cursor: 'garbage' },
        status: 400,
        body: { error: 'Invalid cursor' },
      },
      {
        method: 'GET',
        path: '/v1/suppressions',
        query: { awsAccountId: 'other-org' },
        status: 404,
        body: { error: 'AWS account not found' },
      },
    ]);
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());

    const bad = await client.callTool({
      name: 'list_account_suppressions',
      arguments: { cursor: 'garbage' },
    });
    const missing = await client.callTool({
      name: 'list_account_suppressions',
      arguments: { awsAccountId: 'other-org' },
    });

    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('Invalid cursor');
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain('AWS account not found');
    await client.close();
  });

  it('is read-only and idempotent, and its description states its pagination and truncation', async () => {
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());

    const tool = (await client.listTools()).tools.find(
      (t) => t.name === 'list_account_suppressions'
    );

    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    expect(tool?.description).toMatch(/Pagination:/);
    expect(tool?.description).toMatch(/Truncation:/);
    // The route reads `limit` from every connected account, so a page can exceed it.
    expect(tool?.description).toMatch(/limit[^.]*applies to each connected account/);
    expect(tool?.description).toMatch(/hasMore can read true once when nothing remains/);
    const props = (tool?.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
    expect(props.limit?.description).toMatch(/EACH connected account/);
    await client.close();
  });
});
