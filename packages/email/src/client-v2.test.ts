import { S3Client } from '@aws-sdk/client-s3';
import { SESClient } from '@aws-sdk/client-ses';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import * as old from 'client-sesv2-3-1056';
import { beforeEach, describe, expect, it } from 'vitest';
import { WrapsEmail } from './client';
import { SandboxError, SESError, ValidationError, WrapsEmailError } from './errors';
import { generateConversationId } from './reply-token-codec';
import { TenantNotFoundError, TenantNotReadyError, TenantPausedError } from './tenant-errors';
import type { WrapsEmailConfig } from './types';

// The AWS clients are real; only the network under them is fake. Each test reads the request that
// would go to AWS.
const TENANT = 'crumb-and-clover';
const ACCOUNT = '123456789012';
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' };

type Answer = { status: number; headers?: Record<string, string>; body: string };

function fakeNetwork(answer: (request: any) => Answer) {
  const requests: any[] = [];
  return {
    requests,
    requestHandler: {
      handle: async (request: any) => {
        requests.push(request);
        const { status, headers, body } = answer(request);
        return {
          response: {
            statusCode: status,
            headers: { 'x-amzn-requestid': 'req-1', ...headers },
            body: new Blob([body]).stream(),
          },
        };
      },
    } as any,
  };
}

const sent = (body: object = { MessageId: 'msg-v2' }): Answer => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const refused = (status: number, type: string, message: string): Answer => ({
  status,
  headers: { 'content-type': 'application/json', 'x-amzn-errortype': type },
  body: JSON.stringify({ message }),
});

const v1Response = (action: string) =>
  `<${action}Response xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><${action}Result><MessageId>msg-v1</MessageId></${action}Result><ResponseMetadata><RequestId>req-v1</RequestId></ResponseMetadata></${action}Response>`;

let answer: Answer;
let v1: ReturnType<typeof fakeNetwork>;
let v2: ReturnType<typeof fakeNetwork>;
let s3: ReturnType<typeof fakeNetwork>;

function createEmail(config: WrapsEmailConfig = {}) {
  return new WrapsEmail({
    client: new SESClient({ region: 'us-east-1', credentials, requestHandler: v1.requestHandler }),
    sesv2Client: new SESv2Client({
      region: 'eu-west-1',
      credentials,
      maxAttempts: 1,
      requestHandler: v2.requestHandler,
    }),
    s3Client: new S3Client({ region: 'us-east-1', credentials, requestHandler: s3.requestHandler }),
    inboxBucketName: 'inbox',
    ...config,
  });
}

function bodyOf(request: any) {
  return JSON.parse(
    typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body)
  );
}

const message = {
  from: 'orders@apps.example.com',
  to: 'ada@example.com',
  subject: 'Your order is ready',
  html: '<p>See you at 4.</p>',
};

beforeEach(() => {
  answer = sent();
  v1 = fakeNetwork((request) => ({
    status: 200,
    headers: { 'content-type': 'text/xml' },
    body: String(request.body).includes('Action=SendRawEmail')
      ? v1Response('SendRawEmail')
      : v1Response('SendEmail'),
  }));
  v2 = fakeNetwork(() => answer);
  s3 = fakeNetwork(() => sent());
});

const expectNoRequests = () => {
  expect(v1.requests).toHaveLength(0);
  expect(v2.requests).toHaveLength(0);
  expect(s3.requests).toHaveLength(0);
};

describe('send() through SES v2', () => {
  it('sends as the tenant', async () => {
    const result = await createEmail().send({ ...message, tenant: TENANT });

    expect(result).toEqual({ messageId: 'msg-v2', requestId: 'req-1' });
    expect(v1.requests).toHaveLength(0);
    expect(v2.requests).toHaveLength(1);
    expect(v2.requests[0].path).toBe('/v2/email/outbound-emails');
    expect(bodyOf(v2.requests[0])).toEqual({
      TenantName: TENANT,
      FromEmailAddress: 'orders@apps.example.com',
      Destination: { ToAddresses: ['ada@example.com'] },
      Content: {
        Simple: {
          Subject: { Data: 'Your order is ready', Charset: 'UTF-8' },
          Body: {
            Html: { Data: '<p>See you at 4.</p>', Charset: 'UTF-8' },
            Text: { Data: 'See you at 4.', Charset: 'UTF-8' },
          },
        },
      },
    });
  });

  it('uses SES v1 when there is no tenant and no api option', async () => {
    const email = createEmail();
    const plain = await email.send(message);
    await email.send({ ...message, headers: { 'X-Order': '1' } });

    expect(plain.messageId).toBe('msg-v1');
    expect(v1.requests).toHaveLength(2);
    expect(v2.requests).toHaveLength(0);
  });

  it('uses SES v2 for every send with api: "v2", without a TenantName key', async () => {
    await createEmail({ api: 'v2' }).send(message);

    expect(v1.requests).toHaveLength(0);
    expect(v2.requests).toHaveLength(1);
    expect(bodyOf(v2.requests[0])).not.toHaveProperty('TenantName');
  });

  it.each(['v1', '', null, true])('refuses api: %j', (api) => {
    let error: unknown;
    try {
      createEmail({ api: api as 'v2' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field: 'api' });
  });

  it('sends cc, bcc, tags and the configuration set', async () => {
    await createEmail().send({
      ...message,
      tenant: TENANT,
      to: ['ada@example.com', 'Grace <grace@example.com>'],
      cc: 'cc@example.com',
      bcc: ['bcc@example.com'],
      tags: { kind: 'order' },
      configurationSetName: 'my-set',
    });

    const body = bodyOf(v2.requests[0]);
    expect(body.Destination).toEqual({
      ToAddresses: ['ada@example.com', 'Grace <grace@example.com>'],
      CcAddresses: ['cc@example.com'],
      BccAddresses: ['bcc@example.com'],
    });
    expect(body.EmailTags).toEqual([{ Name: 'kind', Value: 'order' }]);
    expect(body.ConfigurationSetName).toBe('my-set');
  });

  it('adds no configuration set and no tag of its own', async () => {
    await createEmail().send({ ...message, tenant: TENANT });

    const body = bodyOf(v2.requests[0]);
    expect(body).not.toHaveProperty('ConfigurationSetName');
    expect(body).not.toHaveProperty('EmailTags');
  });

  it('leaves the HTML part out of a text-only send', async () => {
    await createEmail().send({
      from: message.from,
      to: message.to,
      subject: 'Hi',
      text: 'Hi',
      tenant: TENANT,
    });

    expect(bodyOf(v2.requests[0]).Content.Simple.Body).toEqual({
      Text: { Data: 'Hi', Charset: 'UTF-8' },
    });
  });
});

describe('headers', () => {
  const headers = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`X-Proof-${i + 1}`, 'x']));

  it('sends 15', async () => {
    await createEmail().send({ ...message, tenant: TENANT, headers: headers(15) });

    const { Headers } = bodyOf(v2.requests[0]).Content.Simple;
    expect(Headers).toHaveLength(15);
    expect(Headers[0]).toEqual({ Name: 'X-Proof-1', Value: 'x' });
  });

  it.each([
    ['a tenant', {}, { tenant: TENANT }],
    ['api: "v2"', { api: 'v2' as const }, {}],
  ])('refuses 16 with %s, before any request', async (_label, config, params) => {
    const error = await createEmail(config)
      .send({ ...message, ...params, headers: headers(16) })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field: 'headers' });
    expectNoRequests();
  });

  it('still allows 16 on SES v1', async () => {
    await createEmail().send({ ...message, headers: headers(16) });
    expect(v1.requests).toHaveLength(1);
  });

  it('treats an empty object as no headers', async () => {
    await createEmail().send({ ...message, tenant: TENANT, headers: {} });
    expect(bodyOf(v2.requests[0]).Content.Simple).not.toHaveProperty('Headers');
  });
});

describe('attachments', () => {
  const contentOf = (attachment: any) =>
    Buffer.from(attachment.RawContent, 'base64').toString('utf8');

  it('sends base64 strings, utf-8 strings and buffers as the bytes they stand for', async () => {
    await createEmail().send({
      ...message,
      tenant: TENANT,
      attachments: [
        { filename: 'a.pdf', content: Buffer.from('café').toString('base64') },
        { filename: 'b.csv', content: Buffer.from('b').toString('base64'), encoding: 'base64' },
        { filename: 'c.txt', content: 'café, plain', encoding: 'utf-8' },
        { filename: 'd.bin', content: Buffer.from('buffer é'), contentType: 'application/x-own' },
      ],
    });

    const { Attachments } = bodyOf(v2.requests[0]).Content.Simple;
    expect(Attachments.map(contentOf)).toEqual(['café', 'b', 'café, plain', 'buffer é']);
    expect(Attachments.map((a: any) => a.FileName)).toEqual(['a.pdf', 'b.csv', 'c.txt', 'd.bin']);
    expect(Attachments.map((a: any) => a.ContentType)).toEqual([
      'application/pdf',
      'text/csv',
      'text/plain',
      'application/x-own',
    ]);
    expect(new Set(Attachments.map((a: any) => a.ContentDisposition))).toEqual(
      new Set(['ATTACHMENT'])
    );
    // SES's default is 7-bit, which damages binary files.
    expect(new Set(Attachments.map((a: any) => a.ContentTransferEncoding))).toEqual(
      new Set(['BASE64'])
    );
  });

  it.each([
    ['file name', { filename: 'a.pdf\r\nX-Evil: 1', content: '' }, 'attachment.filename'],
    [
      'content type',
      { filename: 'a.pdf', content: '', contentType: 'text/plain\nX-Evil: 1' },
      'attachment.contentType',
    ],
  ])('refuses a line break in a %s', async (_label, attachment, field) => {
    const error = await createEmail()
      .send({ ...message, tenant: TENANT, attachments: [attachment] })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field });
    expectNoRequests();
  });

  it('refuses more than 100', async () => {
    const attachments = Array.from({ length: 101 }, () => ({ filename: 'a.txt', content: '' }));
    await expect(
      createEmail().send({ ...message, tenant: TENANT, attachments })
    ).rejects.toBeInstanceOf(ValidationError);
    expectNoRequests();
  });
});

describe('addresses', () => {
  it('escapes quotes and backslashes in a name', async () => {
    await createEmail().send({
      ...message,
      tenant: TENANT,
      from: { email: 'orders@apps.example.com', name: 'Crumb "&" Clover \\ Co' },
    });

    expect(bodyOf(v2.requests[0]).FromEmailAddress).toBe(
      '"Crumb \\"&\\" Clover \\\\ Co" <orders@apps.example.com>'
    );
  });

  it('encodes a long non-ASCII name on one line', async () => {
    const name = 'Boulangerie Crème Brûlée et Pâtisserie Française de la Forêt Enchantée';
    await createEmail().send({
      ...message,
      tenant: TENANT,
      from: { email: 'orders@apps.example.com', name },
      to: { email: 'ada@example.com', name },
      replyTo: { email: 'help@example.com', name },
    });

    const body = bodyOf(v2.requests[0]);
    for (const address of [
      body.FromEmailAddress,
      body.Destination.ToAddresses[0],
      body.ReplyToAddresses[0],
    ]) {
      expect(address).not.toMatch(/[\r\n]/);
      const [, words] = address.match(/^(=\?UTF-8\?B\?.+\?=) <[^>]+>$/) ?? [];
      const parts = words.split(' ');
      expect(parts.length).toBeGreaterThan(1);
      const bytes = parts.map((w: string) => Buffer.from(w.slice(10, -2), 'base64'));
      expect(Buffer.concat(bytes).toString('utf8')).toBe(name);
    }
  });

  it.each([
    ['from', { from: { email: 'a@example.com', name: 'A\r\nBcc: x@example.com' } }],
    ['to', { to: 'a@example.com\nBcc: x@example.com' }],
    ['replyTo', { replyTo: { email: 'a@example.com', name: 'A\nB' } }],
  ])('refuses a line break in %s', async (_field, params) => {
    await expect(
      createEmail().send({ ...message, ...params, tenant: TENANT })
    ).rejects.toBeInstanceOf(ValidationError);
    expectNoRequests();
  });

  it('passes a signed reply-to address through and returns its ids', async () => {
    const secret = { kid: 1, current: Buffer.alloc(32, 7).toString('base64') };
    const conversationId = generateConversationId();
    const email = createEmail({
      replyThreading: {
        ssmClient: {
          send: async () => ({ Parameter: { Value: JSON.stringify(secret) } }),
        } as any,
      },
    });
    const result = await email.send({
      ...message,
      tenant: TENANT,
      conversationId,
    });

    expect(result.conversationId).toBe(conversationId);
    expect(result.sendId).toBeTruthy();
    expect(bodyOf(v2.requests[0]).ReplyToAddresses).toEqual([
      expect.stringMatching(/^[^\s<>]+@r\.mail\.apps\.example\.com$/),
    ]);
  });
});

describe('errors', () => {
  const arn = `arn:aws:ses:eu-west-1:${ACCOUNT}`;
  const paused = refused(
    400,
    'MessageRejected',
    `Sending disabled for <${arn}:tenant/${TENANT}/tn-0example>. For more information, please check the resource configuration and status.`
  );

  it.each([
    [TenantPausedError, 'MessageRejected', paused],
    [
      TenantNotReadyError,
      'AccessDeniedException',
      refused(
        403,
        'AccessDeniedException',
        `Tenant not associated with resources [${arn}:identity/apps.example.com].`
      ),
    ],
    [
      TenantNotFoundError,
      'NotFoundException',
      refused(404, 'NotFoundException', `Tenant ${TENANT} for AwsAccountId ${ACCOUNT} not found.`),
    ],
  ])('throws %o', async (ErrorClass, code, response) => {
    answer = response;
    const error = await createEmail()
      .send({ ...message, tenant: TENANT })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toMatchObject({ code, requestId: 'req-1', retryable: false, tenant: TENANT });
    expect(error.message).not.toMatch(/\d{12}|arn:/);
    expect(error.cause.message).toContain(ACCOUNT);
  });

  it('recognises a paused tenant that a sender in front of SES picked', async () => {
    answer = paused;
    const error = await createEmail({ api: 'v2' })
      .send(message)
      .catch((e) => e);

    expect(error).toBeInstanceOf(TenantPausedError);
    expect(error.tenant).toBeUndefined();
  });

  it('names the region of the v2 client in the unverified-identity error', async () => {
    answer = refused(400, 'MessageRejected', 'Email address is not verified.');
    const error = await createEmail()
      .send({ ...message, tenant: TENANT })
      .catch((e) => e);

    expect(error).toBeInstanceOf(SandboxError);
    expect(error).toMatchObject({ code: 'MessageRejected', region: 'eu-west-1' });
  });

  it('maps every other failure to SESError', async () => {
    answer = refused(400, 'BadRequestException', 'Bad');
    const error = await createEmail()
      .send({ ...message, tenant: TENANT })
      .catch((e) => e);

    expect(error).toBeInstanceOf(SESError);
    expect(error).toMatchObject({ name: 'SESError', code: 'BadRequestException' });
  });
});

describe('a tenant that would be lost stops the call', () => {
  const template = { from: message.from, template: 'welcome' };

  it.each([
    [
      'send() with tenant: undefined',
      (email: WrapsEmail) => email.send({ ...message, tenant: undefined }),
      'tenant',
    ],
    [
      'send() with api: "v2" and tenant: ""',
      () => createEmail({ api: 'v2' }).send({ ...message, tenant: '' }),
      'tenant',
    ],
    [
      'sendBatch() with tenant: undefined',
      (email: WrapsEmail) =>
        email.sendBatch({ from: message.from, entries: [message], tenant: undefined }),
      'tenant',
    ],
    [
      'sendBatch() with a tenant on an entry',
      (email: WrapsEmail) => {
        const rows = [
          { address: 'ada@example.com' },
          { address: 'grace@example.com', slug: TENANT },
        ];
        return email.sendBatch({
          from: message.from,
          entries: rows.map((r) => ({
            to: r.address,
            subject: 'Hi',
            text: 'Hi',
            ...(r.slug ? { tenant: r.slug } : {}),
          })),
        });
      },
      'entries[1].tenant',
    ],
    [
      'sendTemplate()',
      (email: WrapsEmail) => {
        const params = { ...template, to: message.to, templateData: {}, tenant: TENANT };
        return email.sendTemplate(params);
      },
      'tenant',
    ],
    [
      'sendBulkTemplate()',
      (email: WrapsEmail) => {
        const params = {
          ...template,
          destinations: [{ to: message.to, templateData: {} }],
          tenant: TENANT,
        };
        return email.sendBulkTemplate(params);
      },
      'tenant',
    ],
    [
      'sendBulkTemplate() with a tenant on a destination',
      (email: WrapsEmail) => {
        const rows = [
          { address: 'ada@example.com' },
          { address: 'grace@example.com', slug: TENANT },
        ];
        return email.sendBulkTemplate({
          ...template,
          destinations: rows.map((r) => ({
            to: r.address,
            templateData: {},
            ...(r.slug ? { tenant: r.slug } : {}),
          })),
        });
      },
      'destinations[1].tenant',
    ],
    [
      'inbox.reply()',
      (email: WrapsEmail) => {
        const options = { from: message.from, text: 'Hi', tenant: TENANT };
        return email.inbox?.reply('email-1', options);
      },
      'tenant',
    ],
    [
      'inbox.forward()',
      (email: WrapsEmail) => {
        const options = { from: message.from, to: message.to, tenant: TENANT };
        return email.inbox?.forward('email-1', options);
      },
      'tenant',
    ],
  ])('%s', async (_label, call, field) => {
    const error = await Promise.resolve(call(createEmail())).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field });
    expectNoRequests();
  });
});

describe('sendBatch()', () => {
  it('names the tenant on every request of the batch', async () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({
      to: `user${i}@example.com`,
      subject: 'Hi',
      text: 'Hi',
    }));
    answer = sent({ BulkEmailEntryResults: [{ Status: 'SUCCESS', MessageId: 'm' }] });
    await createEmail().sendBatch({ from: message.from, entries, tenant: TENANT });

    expect(v2.requests.map((r) => bodyOf(r).TenantName)).toEqual([TENANT, TENANT]);
  });

  it('has no TenantName key without a tenant', async () => {
    answer = sent({ BulkEmailEntryResults: [{ Status: 'SUCCESS', MessageId: 'm' }] });
    await createEmail().sendBatch({
      from: message.from,
      entries: [{ to: message.to, subject: 'Hi', text: 'Hi' }],
    });

    expect(bodyOf(v2.requests[0])).not.toHaveProperty('TenantName');
  });
});

describe('an @aws-sdk/client-sesv2 that drops the tenant', () => {
  // Every version in our range carries TenantName on a send. This stands for one forced below it.
  it.each([
    ['send()', (email: WrapsEmail) => email.send({ ...message, tenant: TENANT })],
    [
      'sendBatch()',
      async (email: WrapsEmail) => {
        const result = await email.sendBatch({
          from: message.from,
          entries: [{ to: message.to, subject: 'Hi', text: 'Hi' }],
          tenant: TENANT,
        });
        throw new WrapsEmailError(result.results[0].error ?? 'sent');
      },
    ],
  ])('%s sends nothing', async (_label, call) => {
    const sesv2Client = new old.SESv2Client({
      region: 'eu-west-1',
      credentials,
      requestHandler: v2.requestHandler,
    }) as unknown as SESv2Client;
    sesv2Client.middlewareStack.add(
      (next: any) => async (args: any) => {
        const { TenantName: _dropped, ...rest } = bodyOf(args.request);
        args.request.body = JSON.stringify(rest);
        return next(args);
      },
      { step: 'build', priority: 'high' }
    );
    const error = await call(createEmail({ sesv2Client })).catch((e) => e);

    expect(error).toBeInstanceOf(WrapsEmailError);
    expect(error.message).toContain('Nothing was sent to AWS');
    expect(error.message).not.toContain('3.1057');
    expectNoRequests();
  });
});
