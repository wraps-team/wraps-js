import { describe, expect, it } from 'vitest';
import { registerListDomains } from '../../tools/list-domains.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const ACCOUNTS = [
  { id: 'acc-1', accountId: '123456789012', region: 'us-east-1', reachable: true },
  { id: 'acc-2', accountId: '210987654321', region: 'eu-west-1', reachable: false },
];

function row(identity: string, identityType: string | null, awsAccountId = 'acc-1') {
  return {
    identity,
    identityType,
    sendingEnabled: true,
    verificationStatus: 'SUCCESS',
    awsAccountId,
    region: 'us-east-1',
  };
}

function text(result: { content?: unknown }): string {
  return (result.content as { type: string; text: string }[] | undefined)?.[0]?.text ?? '';
}

describe('list_domains', () => {
  it('sends only awsAccountId to the route and returns rows with the account summary', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/domains',
        body: { data: [row('example.com', 'DOMAIN')], accounts: ACCOUNTS },
      },
    ]);
    const client = await connectTool(registerListDomains, makeApiConfig());

    const result = await client.callTool({
      name: 'list_domains',
      arguments: { awsAccountId: 'acc-1', identityType: 'domain', search: 'EXAMPLE' },
    });

    expect(result.isError).toBeFalsy();
    expect(api.calls[0]?.path).toBe('/v1/domains');
    // identityType and search are applied here: the route does not know them.
    expect(api.calls[0]?.query).toEqual({ awsAccountId: 'acc-1' });
    expect(result.structuredContent).toEqual({
      identities: [row('example.com', 'DOMAIN')],
      accounts: ACCOUNTS,
      totalBeforeCap: 1,
      truncated: false,
    });
    await client.close();
  });

  it('filters by identity type and by a case-insensitive substring', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains',
        body: {
          data: [
            row('example.com', 'DOMAIN'),
            row('mail.example.org', 'MANAGED_DOMAIN'),
            row('jo@example.com', 'EMAIL_ADDRESS'),
            row('other.net', 'DOMAIN'),
          ],
          accounts: ACCOUNTS,
        },
        repeat: true,
      },
    ]);
    const client = await connectTool(registerListDomains, makeApiConfig());
    const names = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'list_domains', arguments: args });
      return (result.structuredContent as { identities: { identity: string }[] }).identities.map(
        (i) => i.identity
      );
    };

    expect(await names({ identityType: 'domain' })).toEqual([
      'example.com',
      'mail.example.org',
      'other.net',
    ]);
    expect(await names({ identityType: 'email' })).toEqual(['jo@example.com']);
    expect(await names({ search: 'EXAMPLE' })).toEqual([
      'example.com',
      'mail.example.org',
      'jo@example.com',
    ]);
    expect(await names({ identityType: 'domain', search: 'example' })).toEqual([
      'example.com',
      'mail.example.org',
    ]);
    await client.close();
  });

  it('caps 250 matching rows at 200 and says so', async () => {
    const many = Array.from({ length: 250 }, (_, i) => row(`d${i}.example.com`, 'DOMAIN'));
    mockApi([{ method: 'GET', path: '/v1/domains', body: { data: many, accounts: ACCOUNTS } }]);
    const client = await connectTool(registerListDomains, makeApiConfig());

    const result = await client.callTool({ name: 'list_domains', arguments: {} });

    const out = result.structuredContent as {
      identities: { identity: string }[];
      truncated: boolean;
      totalBeforeCap: number;
    };
    expect(out.identities).toHaveLength(200);
    expect(out.identities[0]?.identity).toBe('d0.example.com');
    expect(out.identities[199]?.identity).toBe('d199.example.com');
    expect(out.truncated).toBe(true);
    expect(out.totalBeforeCap).toBe(250);
    expect(text(result)).toContain('first 200 of 250');
    await client.close();
  });

  it('counts totalBeforeCap after the filters, and does not truncate at exactly 200', async () => {
    const many = [
      ...Array.from({ length: 200 }, (_, i) => row(`d${i}.example.com`, 'DOMAIN')),
      ...Array.from({ length: 30 }, (_, i) => row(`u${i}@example.com`, 'EMAIL_ADDRESS')),
    ];
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains',
        body: { data: many, accounts: ACCOUNTS },
        repeat: true,
      },
    ]);
    const client = await connectTool(registerListDomains, makeApiConfig());

    const filtered = await client.callTool({
      name: 'list_domains',
      arguments: { identityType: 'domain' },
    });
    expect(filtered.structuredContent).toMatchObject({ totalBeforeCap: 200, truncated: false });
    const all = await client.callTool({ name: 'list_domains', arguments: {} });
    expect(all.structuredContent).toMatchObject({ totalBeforeCap: 230, truncated: true });
    await client.close();
  });

  it('names an unreachable account in the text, because its identities are missing', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains',
        body: { data: [row('example.com', 'DOMAIN')], accounts: ACCOUNTS },
      },
    ]);
    const client = await connectTool(registerListDomains, makeApiConfig());

    const result = await client.callTool({ name: 'list_domains', arguments: {} });

    expect(text(result)).toContain('acc-2');
    expect(text(result)).toContain('missing');
    await client.close();
  });

  it('surfaces a 404 for an account that is not in this organization', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains',
        query: { awsAccountId: 'nope' },
        status: 404,
        body: { error: 'AWS account not found' },
      },
    ]);
    const client = await connectTool(registerListDomains, makeApiConfig());

    const result = await client.callTool({
      name: 'list_domains',
      arguments: { awsAccountId: 'nope' },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('AWS account not found');
    await client.close();
  });

  it('is read-only and idempotent, and its description states its pagination and truncation', async () => {
    const client = await connectTool(registerListDomains, makeApiConfig());

    const tool = (await client.listTools()).tools.find((t) => t.name === 'list_domains');

    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    expect(tool?.description).toMatch(/Pagination:/);
    expect(tool?.description).toMatch(/Truncation:/);
    // The route itself stops at 2,000 identities per account.
    expect(tool?.description).toMatch(/up to 2,000 identities per account/);
    expect(tool?.description).not.toMatch(/returns everything/);
    await client.close();
  });
});
