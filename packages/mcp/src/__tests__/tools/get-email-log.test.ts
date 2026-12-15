import { describe, expect, it } from 'vitest';
import { EMAIL_LOG_BODY_CAP, registerGetEmailLog } from '../../tools/get-email-log.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const MESSAGE_ID = '0100018f-aaaa';

/** Every column of the `message_send` table, as the API returns it, with non-null values where it matters. */
function row(body: string | null, overrides: Record<string, unknown> = {}) {
  return {
    id: 'ms_1',
    organizationId: 'org_secret_1',
    contactId: 'c_1',
    awsAccountId: 'aws_1',
    channel: 'email',
    sourceType: 'workflow',
    batchSendId: null,
    workflowExecutionId: 'we_1',
    stepId: 'step_1',
    recipient: 'ada@example.com',
    subject: 'Welcome',
    from: 'hello@example.com',
    fromName: 'Hello',
    emailTemplateId: 't_1',
    body,
    senderId: 'sender_1',
    smsSegmentCount: 2,
    variables: { firstName: 'Ada', secretCode: 'hunter2' },
    messageId: MESSAGE_ID,
    status: 'delivered',
    sentAt: '2026-12-01T10:00:00.000Z',
    deliveredAt: '2026-12-01T10:00:02.000Z',
    openedAt: '2026-12-01T10:05:00.000Z',
    clickedAt: '2026-12-01T10:06:00.000Z',
    bouncedAt: null,
    complainedAt: null,
    suppressedAt: null,
    optedOutAt: '2026-12-02T10:00:00.000Z',
    openUserAgent: 'UA-OPEN-secret',
    clickUserAgent: 'UA-CLICK-secret',
    claimedAt: '2026-12-01T09:59:30.000Z',
    error: null,
    bounceType: null,
    bounceSubType: null,
    clickedUrl: 'https://example.com/docs',
    createdAt: '2026-12-01T09:59:00.000Z',
    ...overrides,
  };
}

const EXPECTED_KEYS = [
  'id',
  'messageId',
  'status',
  'channel',
  'sourceType',
  'recipient',
  'subject',
  'from',
  'fromName',
  'contactId',
  'batchSendId',
  'workflowExecutionId',
  'stepId',
  'emailTemplateId',
  'awsAccountId',
  'sentAt',
  'deliveredAt',
  'openedAt',
  'clickedAt',
  'bouncedAt',
  'complainedAt',
  'suppressedAt',
  'error',
  'bounceType',
  'bounceSubType',
  'clickedUrl',
  'createdAt',
].sort();

describe('get_email_log', () => {
  it('returns the entry without body and variables by default', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: `/v1/email/logs/${MESSAGE_ID}`,
        body: row('<p>Hi Ada, your code is hunter2</p>'),
      },
    ]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      messageId: MESSAGE_ID,
      status: 'delivered',
      recipient: 'ada@example.com',
      sourceType: 'workflow',
      workflowExecutionId: 'we_1',
    });
    const out = result.structuredContent as Record<string, unknown>;
    expect(out).not.toHaveProperty('body');
    expect(out).not.toHaveProperty('bodyLength');
    expect(out).not.toHaveProperty('variables');
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(api.calls[0].query).toEqual({});
  });

  it('returns a short body whole with includeBody, flagged not truncated, and still no variables', async () => {
    mockApi([{ method: 'GET', path: `/v1/email/logs/${MESSAGE_ID}`, body: row('<p>Hi Ada</p>') }]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID, includeBody: true },
    });

    const out = result.structuredContent as Record<string, unknown>;
    expect(out.body).toBe('<p>Hi Ada</p>');
    expect(out.bodyLength).toBe('<p>Hi Ada</p>'.length);
    expect(out.bodyTruncated).toBe(false);
    expect(out).not.toHaveProperty('variables');
  });

  it('cuts a 1 MB body to the cap with includeBody and says how long it was', async () => {
    const big = 'x'.repeat(1_000_000);
    mockApi([{ method: 'GET', path: `/v1/email/logs/${MESSAGE_ID}`, body: row(big) }]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID, includeBody: true },
    });

    const out = result.structuredContent as {
      body: string;
      bodyLength: number;
      bodyTruncated: boolean;
    };
    expect(out.body).toHaveLength(EMAIL_LOG_BODY_CAP);
    expect(out.bodyLength).toBe(1_000_000);
    expect(out.bodyTruncated).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThan(EMAIL_LOG_BODY_CAP * 2 + 5_000);
  });

  it('returns body null with includeBody when the send stored none', async () => {
    mockApi([{ method: 'GET', path: `/v1/email/logs/${MESSAGE_ID}`, body: row(null) }]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID, includeBody: true },
    });

    expect(result.structuredContent).toMatchObject({
      body: null,
      bodyLength: 0,
      bodyTruncated: false,
    });
  });

  it('percent-encodes the message id in the path', async () => {
    const api = mockApi([{ method: 'GET', path: '/v1/email/logs/a%2Fb%3Fc', body: row(null) }]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: 'a/b?c' },
    });

    expect(result.isError).toBeFalsy();
    expect(api.calls[0].path).toBe('/v1/email/logs/a%2Fb%3Fc');
  });

  it('returns exactly the documented keys for a full row, through a client that validates the output schema', async () => {
    mockApi([{ method: 'GET', path: `/v1/email/logs/${MESSAGE_ID}`, body: row('<p>Hi Ada</p>') }]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());
    // listTools caches the advertised outputSchema; callTool then rejects a result that breaks it.
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['get_email_log']);

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID },
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as Record<string, unknown>;
    expect(Object.keys(out).sort()).toEqual(EXPECTED_KEYS);
    for (const hidden of [
      'organizationId',
      'openUserAgent',
      'clickUserAgent',
      'variables',
      'body',
      'senderId',
      'smsSegmentCount',
      'optedOutAt',
      'claimedAt',
    ]) {
      expect(out).not.toHaveProperty(hidden);
    }
    const text = JSON.stringify(result);
    expect(text).not.toContain('org_secret_1');
    expect(text).not.toContain('UA-OPEN-secret');
    expect(text).not.toContain('UA-CLICK-secret');
  });

  it('also validates with includeBody on a cut body', async () => {
    mockApi([
      {
        method: 'GET',
        path: `/v1/email/logs/${MESSAGE_ID}`,
        body: row('y'.repeat(EMAIL_LOG_BODY_CAP + 1)),
      },
    ]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID, includeBody: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ bodyTruncated: true });
  });

  it('removes the query string and fragment from clickedUrl', async () => {
    mockApi([
      {
        method: 'GET',
        path: `/v1/email/logs/${MESSAGE_ID}`,
        body: row(null, {
          clickedUrl: 'https://app.example.com/reset/start?token=SECRET123&u=ada#frag-SECRET',
        }),
      },
    ]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID },
    });

    expect(result.structuredContent).toMatchObject({
      clickedUrl: 'https://app.example.com/reset/start',
    });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  it('keeps a null clickedUrl null and returns an SMS send with its phone recipient', async () => {
    mockApi([
      {
        method: 'GET',
        path: `/v1/email/logs/${MESSAGE_ID}`,
        body: row(null, { channel: 'sms', recipient: '+15555550100', clickedUrl: null }),
      },
    ]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: MESSAGE_ID },
    });

    expect(result.structuredContent).toMatchObject({
      channel: 'sms',
      recipient: '+15555550100',
      clickedUrl: null,
    });
  });

  it('maps a 404 to a not-found tool error', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/email/logs/missing',
        status: 404,
        body: { error: 'Log entry not found' },
      },
    ]);
    const client = await connectTool(registerGetEmailLog, makeApiConfig());

    const result = await client.callTool({
      name: 'get_email_log',
      arguments: { messageId: 'missing' },
    });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain(
      'Not found in this organization'
    );
  });
});
