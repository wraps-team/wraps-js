import { describe, expect, it } from 'vitest';
import { registerGetDomain } from '../../tools/get-domain.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const DETAIL = {
  identity: 'example.com',
  identityType: 'DOMAIN',
  verifiedForSending: true,
  verificationStatus: 'SUCCESS',
  dkim: { status: 'SUCCESS', signingAttributesOrigin: 'AWS_SES', tokens: ['t1', 't2', 't3'] },
  mailFromDomain: { domain: 'mail.example.com', status: 'SUCCESS' },
  feedbackForwarding: true,
  configurationSet: 'wraps-email-tracking',
  awsAccountId: 'acc-1',
  region: 'us-east-1',
  unreachableAccountIds: [],
};

function text(result: { content?: unknown }): string {
  return (result.content as { type: string; text: string }[] | undefined)?.[0]?.text ?? '';
}

describe('get_domain', () => {
  it('reads one identity and passes awsAccountId as a query parameter', async () => {
    const api = mockApi([{ method: 'GET', path: '/v1/domains/example.com', body: DETAIL }]);
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'example.com', awsAccountId: 'acc-1' },
    });

    expect(result.isError).toBeFalsy();
    expect(api.calls[0]).toMatchObject({
      method: 'GET',
      path: '/v1/domains/example.com',
      query: { awsAccountId: 'acc-1' },
    });
    expect(result.structuredContent).toEqual(DETAIL);
    expect(text(result)).toContain('verified for sending');
    await client.close();
  });

  it('percent-encodes an email-address identity in the path', async () => {
    const api = mockApi([
      {
        method: 'GET',
        path: '/v1/domains/jo%40example.com',
        body: {
          ...DETAIL,
          identity: 'jo@example.com',
          identityType: 'EMAIL_ADDRESS',
          dkim: null,
          mailFromDomain: null,
        },
      },
    ]);
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'jo@example.com' },
    });

    expect(result.isError).toBeFalsy();
    expect(api.calls[0]?.path).toBe('/v1/domains/jo%40example.com');
    expect(api.calls[0]?.query).toEqual({});
    expect(text(result)).toContain('no DKIM record');
    await client.close();
  });

  it('surfaces a 503 aws_account_unreachable with the route message that names the fix', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains/example.com',
        status: 503,
        body: {
          error: 'aws_account_unreachable',
          message:
            'The wraps-console-access-role could not be assumed in any connected AWS account. Run `wraps platform update-role`.',
        },
      },
    ]);
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'example.com' },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('aws_account_unreachable');
    expect(text(result)).toContain('wraps platform update-role');
    await client.close();
  });

  it('surfaces a 404 when no account has the identity', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains/nope.example.com',
        status: 404,
        body: { error: 'Identity not found in any connected AWS account' },
      },
    ]);
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'nope.example.com' },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Not found in this organization');
    expect(text(result)).toContain('Identity not found in any connected AWS account');
    await client.close();
  });

  it('surfaces a 429 as a retryable rate limit with the API message', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains/example.com',
        status: 429,
        body: { error: 'SES throttled the request; retry after a short delay' },
      },
    ]);
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'example.com' },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Rate limited');
    expect(text(result)).toContain('SES throttled the request');
    await client.close();
  });

  it('lists the accounts it could not reach, because the identity may live there', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains/example.com',
        body: { ...DETAIL, unreachableAccountIds: ['acc-9'] },
      },
    ]);
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'example.com' },
    });

    expect(text(result)).toContain('acc-9');
    await client.close();
  });

  it('is read-only and idempotent, and its description states its pagination and truncation', async () => {
    const client = await connectTool(registerGetDomain, makeApiConfig());

    const tool = (await client.listTools()).tools.find((t) => t.name === 'get_domain');

    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    expect(tool?.description).toMatch(/Pagination:/);
    expect(tool?.description).toMatch(/Truncation:/);
    // Each status has two causes; the sentence must cover both.
    expect(tool?.description).toMatch(
      /404 means the awsAccountId is not in this organization, or no searched account/
    );
    expect(tool?.description).toMatch(/429 means SES or the Wraps API rate limit/);
    await client.close();
  });
});
