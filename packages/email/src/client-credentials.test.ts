import { SESClient } from '@aws-sdk/client-ses';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { fromTokenFile } from '@aws-sdk/credential-providers';
import { awsCredentialsProvider } from '@vercel/oidc-aws-credentials-provider';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WrapsEmail } from './client';
import type { WrapsEmailConfig } from './types';

// Only the two role providers are faked. The AWS clients are real, so each test
// reads the credentials a request would be signed with.
vi.mock('@aws-sdk/credential-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aws-sdk/credential-providers')>()),
  fromTokenFile: vi.fn(() => async () => ({
    accessKeyId: 'TOKEN_FILE_ROLE_KEY',
    secretAccessKey: 'fake-secret',
  })),
}));

vi.mock('@vercel/oidc-aws-credentials-provider', () => ({
  awsCredentialsProvider: vi.fn(() => async () => ({
    accessKeyId: 'VERCEL_ROLE_KEY',
    secretAccessKey: 'fake-secret',
  })),
}));

const ROLE_ARN = 'arn:aws:iam::123456789012:role/MyEmailRole';
const STATIC_CREDENTIALS = {
  accessKeyId: 'STATIC_KEY',
  secretAccessKey: 'fake-secret',
  sessionToken: 'STATIC_TOKEN',
};

type ClientName = 'ses' | 'sesv2' | 's3' | 'dynamodb' | 'ssm';
type Credentials = { accessKeyId: string; sessionToken?: string; accountId?: string };
type CredentialedClient = { config: { credentials: () => Promise<Credentials> } };

/** Credentials each client signs with, for an instance with every feature on. */
async function signingCredentials(
  config: WrapsEmailConfig
): Promise<Record<ClientName, Credentials>> {
  const email = new WrapsEmail({
    region: 'us-east-1',
    inboxBucketName: 'test-bucket',
    historyTableName: 'test-table',
    replyThreading: {},
    ...config,
  }) as any;
  const read = (client: CredentialedClient) => client.config.credentials();

  return {
    ses: await read(email.sesClient),
    sesv2: await read(email.sesv2Client),
    s3: await read(email.inbox.s3Client),
    dynamodb: await read(email.events.client),
    ssm: await read(email.replyThreading.ssmClient),
  };
}

async function accessKeys(config: WrapsEmailConfig): Promise<Record<ClientName, string>> {
  const { ses, sesv2, s3, dynamodb, ssm } = await signingCredentials(config);
  return {
    ses: ses.accessKeyId,
    sesv2: sesv2.accessKeyId,
    s3: s3.accessKeyId,
    dynamodb: dynamodb.accessKeyId,
    ssm: ssm.accessKeyId,
  };
}

function allClients<T>(value: T): Record<ClientName, T> {
  return { ses: value, sesv2: value, s3: value, dynamodb: value, ssm: value };
}

describe('credentials of every AWS client WrapsEmail builds', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.VERCEL;
    delete process.env.AWS_ROLE_ARN;
    // Ends the AWS chain at its first step, so a client that falls through to it
    // resolves to this key instead of the machine's own profile.
    delete process.env.AWS_PROFILE;
    process.env.AWS_ACCESS_KEY_ID = 'AWS_CHAIN_KEY';
    process.env.AWS_SECRET_ACCESS_KEY = 'fake-secret';
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('uses the role for all five clients when roleArn is set', async () => {
    expect(await accessKeys({ roleArn: ROLE_ARN })).toEqual(allClients('TOKEN_FILE_ROLE_KEY'));
    expect(fromTokenFile).toHaveBeenCalledWith({
      roleArn: ROLE_ARN,
      roleSessionName: 'wraps-email-session',
    });
  });

  it('prefers AWS_ROLE_ARN over static credentials for all five clients', async () => {
    process.env.AWS_ROLE_ARN = ROLE_ARN;

    expect(await accessKeys({ credentials: STATIC_CREDENTIALS })).toEqual(
      allClients('TOKEN_FILE_ROLE_KEY')
    );
    expect(fromTokenFile).toHaveBeenCalledWith(expect.objectContaining({ roleArn: ROLE_ARN }));
  });

  it('uses static credentials for all five clients', async () => {
    expect(await signingCredentials({ credentials: STATIC_CREDENTIALS })).toEqual(
      allClients(expect.objectContaining(STATIC_CREDENTIALS))
    );
  });

  it('keeps accountId from static credentials, which DynamoDB uses to pick its endpoint', async () => {
    const credentials = { ...STATIC_CREDENTIALS, accountId: '123456789012' };

    expect((await signingCredentials({ credentials })).dynamodb.accountId).toBe('123456789012');
  });

  it('uses a credential provider function for all five clients', async () => {
    const credentials = async () => ({
      accessKeyId: 'PROVIDER_KEY',
      secretAccessKey: 'fake-secret',
    });

    expect(await accessKeys({ credentials })).toEqual(allClients('PROVIDER_KEY'));
  });

  it('leaves an injected sesv2Client on its own credentials when roleArn is set', async () => {
    const sesv2Client = new SESv2Client({
      region: 'us-east-1',
      credentials: { accessKeyId: 'INJECTED_KEY', secretAccessKey: 'fake-secret' },
    });

    expect(await accessKeys({ roleArn: ROLE_ARN, sesv2Client })).toEqual({
      ...allClients('TOKEN_FILE_ROLE_KEY'),
      sesv2: 'INJECTED_KEY',
    });
  });

  it('ignores the role for the other clients when client is injected', async () => {
    process.env.AWS_ROLE_ARN = ROLE_ARN;
    const client = new SESClient({
      region: 'us-east-1',
      credentials: { accessKeyId: 'INJECTED_KEY', secretAccessKey: 'fake-secret' },
    });

    expect(await accessKeys({ client, credentials: STATIC_CREDENTIALS })).toEqual({
      ...allClients('STATIC_KEY'),
      ses: 'INJECTED_KEY',
    });
  });

  it('uses the Vercel OIDC provider for all five clients on Vercel', async () => {
    process.env.VERCEL = '1';

    expect(await accessKeys({ roleArn: ROLE_ARN })).toEqual(allClients('VERCEL_ROLE_KEY'));
    expect(awsCredentialsProvider).toHaveBeenCalledTimes(5);
    expect(awsCredentialsProvider).toHaveBeenCalledWith({
      roleArn: ROLE_ARN,
      roleSessionName: 'wraps-email-session',
    });
    expect(fromTokenFile).not.toHaveBeenCalled();
  });
});
