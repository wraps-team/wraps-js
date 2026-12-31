import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WrapsEmail } from './client';

// Unlike client.test.ts, this file leaves ./utils/validation real: the bug
// lives in how the sender's domain is read out of a normalized `from`.
vi.mock('@aws-sdk/client-ses', () => {
  const mockSend = vi.fn();
  return {
    SESClient: vi.fn(function (this: any) {
      this.send = mockSend;
      this.destroy = vi.fn();
      this.config = { region: vi.fn().mockResolvedValue('us-east-1') };
    }),
    SendEmailCommand: vi.fn(function (this: any, input: any) {
      Object.assign(this, input);
    }),
  };
});

const mockSsmSend = vi.fn();
const mockSsmClient = { send: mockSsmSend } as any;

const secret = JSON.stringify({ kid: 1, current: Buffer.alloc(32, 0x11).toString('base64') });

describe('reply threading with a display-name from', () => {
  let email: WrapsEmail;
  let sesSend: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSsmSend.mockReset();
    mockSsmSend.mockResolvedValue({ Parameter: { Value: secret } });
    email = new WrapsEmail({
      region: 'us-east-1',
      replyThreading: { parameterPrefix: '/wraps/email/reply-secret/', ssmClient: mockSsmClient },
    });
    sesSend = (email as any).sesClient.send;
    sesSend.mockResolvedValue({ MessageId: 'm-1', $metadata: { requestId: 'r-1' } });
  });

  it.each([
    ['plain address', 'ada@example.com'],
    ['display name string', 'Ada <ada@example.com>'],
    ['object form', { name: 'Ada', email: 'ada@example.com' }],
    ['quoted name containing @', '"ada@work" <ada@example.com>'],
    ['upper-case domain', 'Ada <ada@EXAMPLE.COM>'],
    ['upper-case domain, plain', 'ada@EXAMPLE.COM'],
  ])('uses example.com for %s', async (_label, from) => {
    await email.send({
      from: from as any,
      to: 'user@example.org',
      subject: 'Hi',
      html: '<p>Hi</p>',
      conversationId: 'AAAAAAAAAAA',
    });

    expect(mockSsmSend).toHaveBeenCalledTimes(1);
    const ssmCommand = mockSsmSend.mock.calls[0][0];
    expect(ssmCommand.input.Name).toBe('/wraps/email/reply-secret/example.com');

    const command = sesSend.mock.calls[0][0];
    expect(command.ReplyToAddresses).toHaveLength(1);
    expect(command.ReplyToAddresses[0].split('@')[1]).toBe('r.mail.example.com');
  });
});
