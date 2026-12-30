import * as current from '@aws-sdk/client-sesv2';
import * as old from 'client-sesv2-3-1056';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ValidationError, WrapsEmailError } from './errors';
import { WrapsEmailSuppression } from './suppression';
import { TenantNotFoundError } from './tenant-errors';

const TENANT = 'crumb-and-clover';
const EMAIL = 'ada@example.com';

// Real clients over a fake network. `requests` holds everything that would reach AWS.
let requests: any[];
let answer: { status: number; type?: string; body: object };

function createClient(ses: typeof current) {
  return new ses.SESv2Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
    maxAttempts: 1,
    requestHandler: {
      handle: async (request: any) => {
        requests.push(request);
        return {
          response: {
            statusCode: answer.status,
            headers: {
              'content-type': 'application/json',
              'x-amzn-requestid': 'req-1',
              ...(answer.type ? { 'x-amzn-errortype': answer.type } : {}),
            },
            body: new Blob([JSON.stringify(answer.body)]).stream(),
          },
        };
      },
    } as any,
  });
}

const calls: Array<
  [name: string, call: (s: WrapsEmailSuppression, o?: { tenant?: string }) => Promise<unknown>]
> = [
  ['get', (s, o) => s.get(EMAIL, o)],
  ['add', (s, o) => s.add(EMAIL, 'BOUNCE', o)],
  ['remove', (s, o) => s.remove(EMAIL, o)],
  ['list', (s, o) => s.list(o)],
];

function tenantOf(request: any) {
  if (request.query?.TenantName) return request.query.TenantName;
  if (!request.body) return undefined;
  const text =
    typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body);
  return JSON.parse(text).TenantName;
}

beforeEach(() => {
  requests = [];
  answer = { status: 200, body: {} };
});

describe('suppression with a tenant', () => {
  it.each(calls)("%s works on that tenant's list", async (_name, call) => {
    await call(new WrapsEmailSuppression(createClient(current)), { tenant: TENANT });

    expect(requests).toHaveLength(1);
    expect(tenantOf(requests[0])).toBe(TENANT);
  });

  it.each(calls)("%s works on the account's list without one", async (_name, call) => {
    await call(new WrapsEmailSuppression(createClient(current)));

    expect(requests).toHaveLength(1);
    expect(tenantOf(requests[0])).toBeUndefined();
  });

  it.each(calls)("%s never falls back to the account's list", async (_name, call) => {
    const suppression = new WrapsEmailSuppression(createClient(current));

    for (const tenant of [undefined, null, '', 'crumb.clover']) {
      const error = await call(suppression, { tenant: tenant as string }).catch((e) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ field: 'tenant' });
    }
    expect(requests).toHaveLength(0);
  });

  it('list keeps its other options', async () => {
    await new WrapsEmailSuppression(createClient(current)).list({
      tenant: TENANT,
      reason: 'COMPLAINT',
      maxResults: 5,
      continuationToken: 'next',
    });

    expect(requests[0].query).toMatchObject({
      TenantName: TENANT,
      Reason: ['COMPLAINT'],
      PageSize: '5',
      NextToken: 'next',
    });
  });

  it.each(calls)('%s throws when there is no such tenant', async (_name, call) => {
    answer = {
      status: 404,
      type: 'NotFoundException',
      body: { message: `Tenant ${TENANT} for AwsAccountId 123456789012 not found.` },
    };
    const error = await call(new WrapsEmailSuppression(createClient(current)), {
      tenant: TENANT,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TenantNotFoundError);
    expect(error).toMatchObject({ code: 'NotFoundException', requestId: 'req-1', tenant: TENANT });
  });

  it("get and remove still treat an address that isn't on the tenant's list as absent", async () => {
    answer = {
      status: 404,
      type: 'NotFoundException',
      body: { message: `Email address ${EMAIL} does not exist on your tenant suppression list.` },
    };
    const suppression = new WrapsEmailSuppression(createClient(current));

    expect(await suppression.get(EMAIL, { tenant: TENANT })).toBeNull();
    await expect(suppression.remove(EMAIL, { tenant: TENANT })).resolves.toBeUndefined();
  });
});

describe('an @aws-sdk/client-sesv2 too old for tenant lists (3.1056.0)', () => {
  let OldSuppression: typeof WrapsEmailSuppression;

  beforeEach(async () => {
    // The whole package at the old version, as in an app whose lockfile pins it.
    vi.resetModules();
    vi.doMock('@aws-sdk/client-sesv2', () => old);
    ({ WrapsEmailSuppression: OldSuppression } = await import('./suppression'));
  });

  afterEach(() => {
    vi.doUnmock('@aws-sdk/client-sesv2');
    vi.resetModules();
  });

  it.each(calls)('%s sends nothing with a tenant', async (_name, call) => {
    const suppression = new OldSuppression(createClient(old as unknown as typeof current));
    const error = await call(suppression, { tenant: TENANT }).catch((e) => e);

    expect(requests).toHaveLength(0);
    expect(error.name).toBe(new WrapsEmailError('').name);
    expect(error.message).toContain('@aws-sdk/client-sesv2 3.1057.0 or later');
  });

  it.each(calls)('%s still works without a tenant', async (_name, call) => {
    await call(new OldSuppression(createClient(old as unknown as typeof current)));
    expect(requests).toHaveLength(1);
  });
});
