import * as current from '@aws-sdk/client-sesv2';
import * as old from 'client-sesv2-3-1056';
import { describe, expect, it } from 'vitest';
import { WrapsEmailError } from '../errors';
import { guardRequest, hasTenantName, NEEDS_3_1057, NEEDS_NEWER } from './wire-guard';

type SesV2 = typeof current;
const TENANT = 'crumb-and-clover';
const versions = { current, old: old as unknown as SesV2 };

/** A real client whose requests end here. Every request that would leave is counted. */
function createClient(ses: SesV2) {
  const requests: any[] = [];
  const client = new ses.SESv2Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
    maxAttempts: 1,
    requestHandler: {
      handle: async (request: any) => {
        requests.push(request);
        throw new Error('request left the client');
      },
    } as any,
  });
  return { client, requests };
}

function bodyOf(request: any) {
  return JSON.parse(
    typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body)
  );
}

const EmailAddress = 'ada@example.com';
const SuppressionAttributes = {
  SuppressionScope: 'TENANT',
  SuppressedReasons: ['BOUNCE', 'COMPLAINT'],
} as const;

const calls: Array<
  [name: string, build: (ses: SesV2) => any, sent: (request: any) => unknown, value: unknown]
> = [
  [
    'PutSuppressedDestination',
    (ses) =>
      guardRequest(
        new ses.PutSuppressedDestinationCommand({
          EmailAddress,
          Reason: 'BOUNCE',
          TenantName: TENANT,
        }),
        hasTenantName(TENANT),
        NEEDS_3_1057
      ),
    (request) => bodyOf(request).TenantName,
    TENANT,
  ],
  [
    'GetSuppressedDestination',
    (ses) =>
      guardRequest(
        new ses.GetSuppressedDestinationCommand({ EmailAddress, TenantName: TENANT }),
        hasTenantName(TENANT),
        NEEDS_3_1057
      ),
    (request) => request.query.TenantName,
    TENANT,
  ],
  [
    'DeleteSuppressedDestination',
    (ses) =>
      guardRequest(
        new ses.DeleteSuppressedDestinationCommand({ EmailAddress, TenantName: TENANT }),
        hasTenantName(TENANT),
        NEEDS_3_1057
      ),
    (request) => request.query.TenantName,
    TENANT,
  ],
  [
    'ListSuppressedDestinations',
    (ses) =>
      guardRequest(
        new ses.ListSuppressedDestinationsCommand({ PageSize: 10, TenantName: TENANT }),
        hasTenantName(TENANT),
        NEEDS_3_1057
      ),
    (request) => request.query.TenantName,
    TENANT,
  ],
  [
    'CreateTenant with SuppressionAttributes',
    (ses) =>
      guardRequest(
        new ses.CreateTenantCommand({
          TenantName: TENANT,
          SuppressionAttributes: { ...SuppressionAttributes, SuppressedReasons: ['BOUNCE'] },
        }),
        (sent) => sent.SuppressionAttributes !== undefined,
        NEEDS_3_1057
      ),
    (request) => bodyOf(request).SuppressionAttributes.SuppressionScope,
    'TENANT',
  ],
  [
    'ListTenants with Filter',
    (ses) =>
      guardRequest(
        new ses.ListTenantsCommand({ Filter: { SENDING_STATUS: 'DISABLED' } }),
        (sent) => sent.Filter !== undefined,
        NEEDS_NEWER
      ),
    (request) => bodyOf(request).Filter,
    { SENDING_STATUS: 'DISABLED' },
  ],
];

describe('guardRequest', () => {
  it.each(calls)('%s: 3.1056.0 drops the field, so nothing is sent', async (_name, build) => {
    const { client, requests } = createClient(versions.old);
    const error = await client.send(build(versions.old)).catch((e: unknown) => e);

    expect(requests).toHaveLength(0);
    expect(error).toBeInstanceOf(WrapsEmailError);
    expect((error as Error).message).toContain('Nothing was sent to AWS');
    expect((error as Error).message).toContain('pnpm up @aws-sdk/client-sesv2');
  });

  it.each(calls)(
    '%s: the installed version sends one request with the field',
    async (_name, build, sent, value) => {
      const { client, requests } = createClient(versions.current);
      const error = await client.send(build(versions.current)).catch((e: unknown) => e);

      expect((error as Error).message).toBe('request left the client');
      expect(requests).toHaveLength(1);
      expect(sent(requests[0])).toEqual(value);
    }
  );

  it.each([
    ['a string', (body: Uint8Array) => new TextDecoder().decode(body), 1],
    ['bytes', (body: Uint8Array) => new Uint8Array(body), 1],
    ['a stream it cannot read', (body: Uint8Array) => new Blob([body as any]).stream(), 0],
    ['text that is not JSON', () => 'TenantName', 0],
    ['nothing', () => undefined, 0],
  ])('reads a body that is %s', async (_label, convert, count) => {
    const { client, requests } = createClient(versions.current);
    const command = guardRequest(
      new current.PutSuppressedDestinationCommand({
        EmailAddress,
        Reason: 'BOUNCE',
        TenantName: TENANT,
      }),
      hasTenantName(TENANT),
      NEEDS_3_1057
    );
    command.middlewareStack.add(
      (next: any) => async (args: any) => {
        args.request.body = convert(args.request.body);
        return next(args);
      },
      { step: 'build', priority: 'high' }
    );

    await client.send(command).catch(() => undefined);
    expect(requests).toHaveLength(count);
  });

  it('blocks a request that names another tenant', async () => {
    const { client, requests } = createClient(versions.current);
    const command = guardRequest(
      new current.GetSuppressedDestinationCommand({ EmailAddress, TenantName: 'someone-else' }),
      hasTenantName(TENANT),
      NEEDS_3_1057
    );
    await expect(client.send(command)).rejects.toBeInstanceOf(WrapsEmailError);
    expect(requests).toHaveLength(0);
  });

  it('names the version only where one is known', () => {
    expect(NEEDS_3_1057).toContain('@aws-sdk/client-sesv2 3.1057.0 or later');
    expect(NEEDS_NEWER).toContain('a newer @aws-sdk/client-sesv2');
    expect(NEEDS_NEWER).not.toContain('3.1057');
  });
});
