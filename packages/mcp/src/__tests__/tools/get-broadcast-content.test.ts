import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiToolServer } from '../../api-tools.ts';
import { registerGetBroadcastContent } from '../../tools/get-broadcast-content.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

const EMAIL_DRAFT = {
  id: 'bcs_1',
  status: 'draft',
  channel: 'email',
  name: 'October digest',
  subject: 'What shipped in October',
  previewText: 'Three things',
  from: 'news@example.com',
  fromName: 'Example News',
  replyTo: 'support@example.com',
  templateId: null,
  htmlContent: '<p>Hello {{firstName}}</p>',
  textContent: 'Hello {{firstName}}',
  variableMappings: [
    { variableName: 'firstName', source: { type: 'contact', field: 'firstName' } },
  ],
  body: null,
  senderId: null,
  audienceType: 'topic',
  topicId: 'top_1',
  segmentId: null,
  awsAccountId: '123456789012',
  scheduledFor: null,
  updatedAt: '2026-10-01T09:58:00.000Z',
};

async function call(client: Client, id = 'bcs_1'): Promise<ToolResult> {
  return (await client.callTool({
    name: 'get_broadcast_content',
    arguments: { id },
  })) as ToolResult;
}

describe('get_broadcast_content', () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  it('returns every content field and calls the content path with the id encoded', async () => {
    const api = mockApi([
      { method: 'GET', path: '/v1/batch/bcs_1%2F2/content', body: EMAIL_DRAFT },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client, 'bcs_1/2');

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      ...EMAIL_DRAFT,
      htmlLength: EMAIL_DRAFT.htmlContent.length,
      htmlTruncated: false,
    });
    expect(result.content[0].text).toContain('What shipped in October');
    expect(result.content[0].text).toContain('news@example.com');
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0].method).toBe('GET');
    expect(api.calls[0].path).toBe('/v1/batch/bcs_1%2F2/content');
    expect(api.calls[0].headers.authorization).toBe('Bearer test-token-not-real');
  });

  it('cuts a 60,000 character htmlContent to 50,000 and reports the full length', async () => {
    const html = `${'a'.repeat(50_000)}${'b'.repeat(10_000)}`;
    mockApi([
      {
        method: 'GET',
        path: '/v1/batch/bcs_1/content',
        body: { ...EMAIL_DRAFT, htmlContent: html },
      },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client);

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent?.htmlContent).toBe('a'.repeat(50_000));
    expect(result.structuredContent?.htmlLength).toBe(60_000);
    expect(result.structuredContent?.htmlTruncated).toBe(true);
    expect(result.structuredContent?.subject).toBe('What shipped in October');
    expect(result.content[0].text).toContain('50000 of 60000');
  });

  it('leaves a body of exactly 50,000 characters whole', async () => {
    const html = 'a'.repeat(50_000);
    mockApi([
      {
        method: 'GET',
        path: '/v1/batch/bcs_1/content',
        body: { ...EMAIL_DRAFT, htmlContent: html },
      },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client);

    expect(result.structuredContent?.htmlContent).toBe(html);
    expect(result.structuredContent?.htmlLength).toBe(50_000);
    expect(result.structuredContent?.htmlTruncated).toBe(false);
  });

  it('does not split an emoji at the cut', async () => {
    const html = `${'a'.repeat(49_999)}😀tail`;
    mockApi([
      {
        method: 'GET',
        path: '/v1/batch/bcs_1/content',
        body: { ...EMAIL_DRAFT, htmlContent: html },
      },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client);

    expect(result.structuredContent?.htmlContent).toBe('a'.repeat(49_999));
    expect(result.structuredContent?.htmlLength).toBe(html.length);
    expect(result.structuredContent?.htmlTruncated).toBe(true);
  });

  it('points a template broadcast at the template tools and reports no html', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/batch/bcs_1/content',
        body: { ...EMAIL_DRAFT, templateId: 'tpl_9', htmlContent: null, textContent: null },
      },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client);

    expect(result.structuredContent).toMatchObject({
      templateId: 'tpl_9',
      htmlContent: null,
      htmlLength: 0,
      htmlTruncated: false,
    });
    expect(result.content[0].text).toContain('template tpl_9');
    expect(result.content[0].text).toContain('get_template');
    expect(result.content[0].text).not.toContain('render_template');
  });

  it('returns the SMS body and sender id', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/batch/bcs_sms/content',
        body: {
          id: 'bcs_sms',
          status: 'scheduled',
          channel: 'sms',
          name: 'Reminder',
          body: 'Your table is ready',
          senderId: 'snd_1',
          scheduledFor: '2026-12-20T09:00:00.000Z',
        },
      },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client, 'bcs_sms');

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      channel: 'sms',
      body: 'Your table is ready',
      senderId: 'snd_1',
      scheduledFor: '2026-12-20T09:00:00.000Z',
      subject: null,
      htmlContent: null,
    });
  });

  it('is in the hosted tool list, read-only', async () => {
    const server = createApiToolServer({
      token: 'test-token-not-real',
      tokenType: 'api-key',
      apiBase: 'https://api.wraps.test',
      source: 'hosted',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'get_broadcast_content');

    expect(tool).toBeDefined();
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.description).not.toContain('render_template');
  });

  it('maps a 404 from the API to a not-found tool error that says what to check', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/batch/bcs_missing/content',
        status: 404,
        body: { error: 'Batch not found' },
      },
    ]);
    client = await connectTool(registerGetBroadcastContent, makeApiConfig());

    const result = await call(client, 'bcs_missing');

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Not found in this organization');
    expect(result.content[0].text).toContain('matching list tool');
    expect(api.calls).toHaveLength(1);
  });
});
