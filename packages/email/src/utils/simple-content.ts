import type { SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { ValidationError } from '../errors';
import type { Attachment, EmailAddress, SendEmailParams } from '../types';
import { assertNoHeaderInjection } from './headers';
import { formatEmailAddress, getMimeType } from './mime';

const MAX_ATTACHMENTS = 100;

export interface SimpleEmailParts {
  /** The body as it goes out: React rendered, plain text filled in. */
  html?: string;
  text?: string;
  /** Validated custom headers. */
  headers?: Array<{ name: string; value: string }>;
  /** A signed reply-to address. It replaces `params.replyTo` and is sent as it is. */
  signedReplyTo?: string[];
  tenant?: string;
}

/**
 * One address for SES v2. `formatEmailAddress` escapes or encodes the name and refuses CR and LF, so
 * the only line breaks left are the folds between its encoded-words. SES v2 takes addresses as JSON
 * values, where the words are separated by a space alone.
 */
function toAddress(address: string | EmailAddress): string {
  return formatEmailAddress(address).replace(/\r\n /g, ' ');
}

function toAddresses(addresses: string | string[] | EmailAddress | EmailAddress[]): string[] {
  return (Array.isArray(addresses) ? addresses : [addresses]).map(toAddress);
}

function toSimpleAttachment(attachment: Attachment) {
  const { filename, content, encoding } = attachment;
  const contentType = getMimeType(filename, attachment.contentType);
  assertNoHeaderInjection(contentType, 'attachment.contentType');
  assertNoHeaderInjection(filename, 'attachment.filename');

  return {
    FileName: filename,
    ContentType: contentType,
    ContentDisposition: 'ATTACHMENT' as const,
    // How SES writes the file into the message. Its default is 7-bit, which damages binary files.
    ContentTransferEncoding: 'BASE64' as const,
    RawContent:
      typeof content === 'string'
        ? Buffer.from(content, encoding === 'utf-8' ? 'utf-8' : 'base64')
        : content,
  };
}

/** Build the SES v2 `SendEmail` input, with `Content.Simple`, for a `send()` call. */
export function buildSimpleEmailInput(
  params: SendEmailParams,
  parts: SimpleEmailParts
): SendEmailCommandInput {
  const { html, text, headers, signedReplyTo, tenant } = parts;
  const { attachments } = params;

  if (attachments && attachments.length > MAX_ATTACHMENTS) {
    throw new ValidationError(
      `Maximum ${MAX_ATTACHMENTS} attachments allowed per email`,
      'attachments'
    );
  }

  return {
    ...(tenant ? { TenantName: tenant } : {}),
    FromEmailAddress: toAddress(params.from),
    Destination: {
      ToAddresses: toAddresses(params.to),
      CcAddresses: params.cc ? toAddresses(params.cc) : undefined,
      BccAddresses: params.bcc ? toAddresses(params.bcc) : undefined,
    },
    ReplyToAddresses: signedReplyTo ?? (params.replyTo ? toAddresses(params.replyTo) : undefined),
    Content: {
      Simple: {
        Subject: { Data: params.subject, Charset: 'UTF-8' },
        Body: {
          Html: html ? { Data: html, Charset: 'UTF-8' } : undefined,
          Text: text ? { Data: text, Charset: 'UTF-8' } : undefined,
        },
        Headers: headers?.length
          ? headers.map(({ name, value }) => ({ Name: name, Value: value }))
          : undefined,
        Attachments: attachments?.length ? attachments.map(toSimpleAttachment) : undefined,
      },
    },
    EmailTags: params.tags
      ? Object.entries(params.tags).map(([Name, Value]) => ({ Name, Value }))
      : undefined,
    ConfigurationSetName: params.configurationSetName,
  };
}
