import { describe, expect, it } from 'vitest';
import { registerGetDomain } from '../../tools/get-domain.ts';
import { registerGetLibraryFile } from '../../tools/get-library-file.ts';
import { registerListAccountSuppressions } from '../../tools/list-account-suppressions.ts';
import { registerListAwsAccounts } from '../../tools/list-aws-accounts.ts';
import { registerListDomains } from '../../tools/list-domains.ts';
import { registerListLibraryFiles } from '../../tools/list-library-files.ts';
import { registerPutLibraryFile } from '../../tools/put-library-file.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

/**
 * A client that lists tools first validates each result's structuredContent against the tool's
 * outputSchema, which rejects fields it does not list. The API may add fields at any time, so each
 * tool must rebuild its output from a fixed field list. Every object below carries an extra field.
 */
const EXTRA = { futureField: 'x' };

function text(result: { content?: unknown }): string {
  return (result.content as { type: string; text: string }[] | undefined)?.[0]?.text ?? '';
}

describe('account tools against a client that validates outputSchema', () => {
  it('list_aws_accounts ignores unknown fields on a connection', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/connections',
        body: {
          connections: [
            {
              id: 'acc-1',
              accountId: '123456789012',
              name: 'Prod',
              region: 'us-east-1',
              isVerified: true,
              emailEnabled: true,
              smsEnabled: false,
              webhookConnected: true,
              lastVerifiedAt: null,
              lastEventReceivedAt: null,
              createdAt: '2026-10-01T10:00:00.000Z',
              ...EXTRA,
            },
          ],
        },
      },
    ]);
    const client = await connectTool(registerListAwsAccounts, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({ name: 'list_aws_accounts', arguments: {} });

    expect(result.isError, text(result)).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).not.toContain('futureField');
    await client.close();
  });

  it('list_domains ignores unknown fields on rows and account summaries', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains',
        body: {
          data: [
            {
              identity: 'example.com',
              identityType: 'DOMAIN',
              sendingEnabled: true,
              verificationStatus: 'SUCCESS',
              awsAccountId: 'acc-1',
              region: 'us-east-1',
              ...EXTRA,
            },
          ],
          accounts: [
            {
              id: 'acc-1',
              accountId: '123456789012',
              region: 'us-east-1',
              reachable: true,
              ...EXTRA,
            },
          ],
        },
      },
    ]);
    const client = await connectTool(registerListDomains, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({ name: 'list_domains', arguments: {} });

    expect(result.isError, text(result)).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).not.toContain('futureField');
    await client.close();
  });

  it('get_domain ignores unknown fields at every level', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/domains/example.com',
        body: {
          identity: 'example.com',
          identityType: 'DOMAIN',
          verifiedForSending: true,
          verificationStatus: 'SUCCESS',
          dkim: { status: 'SUCCESS', signingAttributesOrigin: 'AWS_SES', tokens: ['t1'], ...EXTRA },
          mailFromDomain: { domain: 'mail.example.com', status: 'SUCCESS', ...EXTRA },
          feedbackForwarding: true,
          configurationSet: null,
          awsAccountId: 'acc-1',
          region: 'us-east-1',
          unreachableAccountIds: [],
          ...EXTRA,
        },
      },
    ]);
    const client = await connectTool(registerGetDomain, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({
      name: 'get_domain',
      arguments: { identity: 'example.com' },
    });

    expect(result.isError, text(result)).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).not.toContain('futureField');
    await client.close();
  });

  it('list_account_suppressions ignores unknown fields on entries and the page', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/suppressions',
        body: {
          entries: [
            {
              email: 'a@example.com',
              reason: 'BOUNCE',
              lastUpdated: '2026-11-01T10:00:00.000Z',
              awsAccountId: 'acc-1',
              region: 'us-east-1',
              ...EXTRA,
            },
          ],
          hasMore: false,
          deniedAccountIds: [],
          unreachableAccountIds: [],
          ...EXTRA,
        },
      },
    ]);
    const client = await connectTool(registerListAccountSuppressions, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({ name: 'list_account_suppressions', arguments: {} });

    expect(result.isError, text(result)).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).not.toContain('futureField');
    await client.close();
  });
});

describe('library tools against a client that validates outputSchema', () => {
  const FILE = {
    path: 'components/footer.tsx',
    sourceHash: 'a'.repeat(64),
    version: 1,
    updatedAt: '2026-11-01T10:00:00.000Z',
    lastEditedFrom: null,
  };

  it('list_library_files ignores unknown fields on files and the list', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/templates/library',
        body: { files: [{ ...FILE, usedBy: 0, ...EXTRA }], ...EXTRA },
      },
    ]);
    const client = await connectTool(registerListLibraryFiles, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({ name: 'list_library_files', arguments: {} });

    expect(result.isError, text(result)).toBeFalsy();
    expect(result.structuredContent).toEqual({ files: [{ ...FILE, usedBy: 0 }], count: 1 });
    await client.close();
  });

  it('get_library_file ignores unknown fields on the file', async () => {
    mockApi([
      {
        method: 'GET',
        path: '/v1/templates/library/file',
        body: { ...FILE, source: 'export {};', ...EXTRA },
      },
    ]);
    const client = await connectTool(registerGetLibraryFile, makeApiConfig());
    await client.listTools();

    const result = await client.callTool({
      name: 'get_library_file',
      arguments: { path: FILE.path },
    });

    expect(result.isError, text(result)).toBeFalsy();
    expect(result.structuredContent).toEqual({ ...FILE, source: 'export {};' });
    await client.close();
  });

  it('put_library_file ignores unknown fields on the answer', async () => {
    const written = {
      path: FILE.path,
      sourceHash: FILE.sourceHash,
      version: 1,
      created: true,
      unchanged: false,
    };
    mockApi([
      { method: 'PUT', path: '/v1/templates/library/file', body: { ...written, ...EXTRA } },
    ]);
    const client = await connectTool(registerPutLibraryFile, makeApiConfig({ writeEnabled: true }));
    await client.listTools();

    const result = await client.callTool({
      name: 'put_library_file',
      arguments: { path: FILE.path, source: 'export {};', ifMatch: 'empty' },
    });

    expect(result.isError, text(result)).toBeFalsy();
    expect(result.structuredContent).toEqual(written);
    await client.close();
  });
});
