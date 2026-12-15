import { describe, expect, it } from 'vitest';
import { registerListAwsAccounts } from '../../tools/list-aws-accounts.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const ROW = {
  id: '5f0c1c7e-1111-4222-8333-444455556666',
  accountId: '123456789012',
  name: 'Production',
  region: 'us-east-1',
  isVerified: true,
  emailEnabled: true,
  smsEnabled: false,
  webhookConnected: true,
  lastVerifiedAt: '2026-11-01T10:00:00.000Z',
  lastEventReceivedAt: null,
  createdAt: '2026-10-01T10:00:00.000Z',
};

function text(result: { content?: unknown }): string {
  return (result.content as { type: string; text: string }[] | undefined)?.[0]?.text ?? '';
}

describe('list_aws_accounts', () => {
  it('reads GET /v1/connections with no query and returns the route fields', async () => {
    const api = mockApi([{ method: 'GET', path: '/v1/connections', body: { connections: [ROW] } }]);
    const client = await connectTool(registerListAwsAccounts, makeApiConfig());

    const result = await client.callTool({ name: 'list_aws_accounts', arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ method: 'GET', path: '/v1/connections', query: {} });
    expect(result.structuredContent).toEqual({ accounts: [ROW] });
    expect(text(result)).toContain(`id ${ROW.id}`);
    await client.close();
  });

  it('never outputs a webhookSecret or any other unlisted field, even when the route returns one', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/connections',
        body: {
          connections: [
            {
              ...ROW,
              webhookSecret: 'whsec_LEAKED',
              externalId: 'ext_LEAKED',
              roleArn: 'arn:LEAKED',
            },
          ],
        },
      },
    ]);
    const client = await connectTool(registerListAwsAccounts, makeApiConfig());

    const result = await client.callTool({ name: 'list_aws_accounts', arguments: {} });

    const everything = JSON.stringify(result);
    expect(everything).not.toContain('LEAKED');
    expect(everything).not.toContain('webhookSecret');
    expect(result.structuredContent).toEqual({ accounts: [ROW] });
    await client.close();
  });

  it('says so when no account is connected', async () => {
    mockApi([{ method: 'GET', path: '/v1/connections', body: { connections: [] } }]);
    const client = await connectTool(registerListAwsAccounts, makeApiConfig());

    const result = await client.callTool({ name: 'list_aws_accounts', arguments: {} });

    expect(result.structuredContent).toEqual({ accounts: [] });
    expect(text(result)).toContain('No AWS accounts are connected');
    await client.close();
  });

  it('surfaces a 403 from a key without the connections scope', async () => {
    mockApi([
      { method: 'GET', path: '/v1/connections', status: 403, body: { error: 'Missing scope' } },
    ]);
    const client = await connectTool(registerListAwsAccounts, makeApiConfig());

    const result = await client.callTool({ name: 'list_aws_accounts', arguments: {} });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Permission denied');
    await client.close();
  });

  it('is read-only and idempotent, and its description states its pagination and truncation', async () => {
    const client = await connectTool(registerListAwsAccounts, makeApiConfig());

    const tool = (await client.listTools()).tools.find((t) => t.name === 'list_aws_accounts');

    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    expect(tool?.description).toMatch(/Pagination:/);
    expect(tool?.description).toMatch(/Truncation:/);
    // webhookConnected only means a secret was issued: the text must not promise events arrive.
    expect(tool?.description).toMatch(/does not prove events arrive/);
    expect(tool?.description).not.toMatch(/events reach Wraps/);
    const accounts = (tool?.outputSchema?.properties ?? {}) as {
      accounts?: { items?: { properties?: Record<string, { description?: string }> } };
    };
    const field = accounts.accounts?.items?.properties?.webhookConnected;
    expect(field?.description).toMatch(/does not prove events arrive/);
    await client.close();
  });
});
