import { describe, expect, it } from 'vitest';
import { registerListEmailLogs } from '../../tools/list-email-logs.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const ROW = {
  id: 'ms_1',
  messageId: '0100018f-aaaa',
  status: 'bounced',
  recipient: 'ada@example.com',
  subject: 'Welcome',
  from: 'hello@example.com',
  sourceType: 'batch',
  sentAt: '2026-12-01T10:00:00.000Z',
  deliveredAt: null,
  bouncedAt: '2026-12-01T10:00:05.000Z',
  bouncedSubType: 'General',
  createdAt: '2026-12-01T09:59:00.000Z',
};

describe('list_email_logs', () => {
  it('passes status and limit as query parameters and returns the rows with total', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/email/logs',
        query: { status: 'bounced', limit: '5' },
        body: { logs: [ROW], total: 1, nextCursor: null },
      },
    ]);
    const client = await connectTool(registerListEmailLogs, makeApiConfig());

    const result = await client.callTool({
      name: 'list_email_logs',
      arguments: { status: 'bounced', limit: 5 },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      logs: [ROW],
      total: 1,
      nextCursor: null,
      hasMore: false,
    });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].query).toEqual({ status: 'bounced', limit: '5' });
    expect(api.calls[0].headers.authorization).toBe('Bearer test-token-not-real');
  });

  it('sends no filters when none are given', async () => {
    const api = mockApi([
      { method: 'GET', path: '/v1/email/logs', body: { logs: [], total: 0, nextCursor: null } },
    ]);
    const client = await connectTool(registerListEmailLogs, makeApiConfig());

    const result = await client.callTool({ name: 'list_email_logs', arguments: {} });

    expect(result.structuredContent).toMatchObject({ logs: [], hasMore: false });
    expect(api.calls[0].query).toEqual({});
  });

  it('pages: nextCursor sets hasMore, and the cursor goes back unchanged (total is null on page two)', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/email/logs',
        query: {},
        body: { logs: [ROW], total: 2, nextCursor: 'cursor-2' },
      },
      {
        method: 'GET',
        path: '/v1/email/logs',
        query: { cursor: 'cursor-2' },
        body: { logs: [{ ...ROW, id: 'ms_2' }], total: null, nextCursor: null },
      },
    ]);
    const client = await connectTool(registerListEmailLogs, makeApiConfig());

    const first = await client.callTool({ name: 'list_email_logs', arguments: {} });
    expect(first.structuredContent).toMatchObject({
      hasMore: true,
      nextCursor: 'cursor-2',
      total: 2,
    });

    const second = await client.callTool({
      name: 'list_email_logs',
      arguments: { cursor: 'cursor-2' },
    });
    expect(second.structuredContent).toMatchObject({
      hasMore: false,
      nextCursor: null,
      total: null,
      logs: [{ id: 'ms_2' }],
    });
    expect(api.calls[1].query).toEqual({ cursor: 'cursor-2' });
  });

  it('rejects a status the route does not accept and a limit over 100 without calling the API', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerListEmailLogs, makeApiConfig());

    const badStatus = await client.callTool({
      name: 'list_email_logs',
      arguments: { status: 'lost' },
    });
    const badLimit = await client.callTool({ name: 'list_email_logs', arguments: { limit: 101 } });

    expect(badStatus.isError).toBe(true);
    expect(badLimit.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });

  it('maps an API 401 to an actionable tool error', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/email/logs',
        status: 401,
        body: { error: 'Unauthorized', code: 'UNAUTHORIZED' },
      },
    ]);
    const client = await connectTool(registerListEmailLogs, makeApiConfig());

    const result = await client.callTool({ name: 'list_email_logs', arguments: {} });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain('UNAUTHORIZED');
  });

  it('refuses with no request when no credential is configured', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerListEmailLogs, makeApiConfig({ api: null }));

    const result = await client.callTool({ name: 'list_email_logs', arguments: {} });

    expect(result.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });
});
