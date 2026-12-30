import type { S3Client } from '@aws-sdk/client-s3';
import type { SESClient } from '@aws-sdk/client-ses';
import type { SESv2Client } from '@aws-sdk/client-sesv2';
import type { SSMClient } from '@aws-sdk/client-ssm';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsCredentialIdentityProvider } from '@aws-sdk/types';
import type React from 'react';
import type { TenantErrorCode } from './tenant-errors';

/**
 * Reply-threading configuration.
 *
 * When set, `WrapsEmail` enables signed reply-to generation. Callers pass
 * `conversationId` to `send()` / `sendTemplate()` / etc. to opt in per-message.
 */
export interface ReplyThreadingConfig {
  /**
   * SSM parameter name prefix where per-domain signing secrets live.
   * Default: `"/wraps/email/reply-secret/"`.
   */
  parameterPrefix?: string;

  /**
   * Global override for the reply domain. If unset, the reply domain is
   * auto-derived as `r.mail.{fromDomain}`. Per-send `replyDomain` still wins.
   */
  replyDomain?: string;

  /**
   * Pre-configured SSM client. If omitted, one is built from the standard
   * config (region / roleArn / credentials / endpoint).
   */
  ssmClient?: SSMClient;

  /**
   * Default token TTL in seconds. `0` = infinite. Defaults to 90 days.
   */
  ttlSeconds?: number;

  /**
   * Per-domain secret cache TTL in milliseconds. Defaults to 5 minutes.
   */
  cacheTtlMs?: number;
}

export interface WrapsEmailConfig {
  /**
   * Pre-configured SES client for advanced authentication scenarios
   * When provided, takes precedence over region, credentials, roleArn, and endpoint
   *
   * @example
   * ```typescript
   * // Multi-account setup with two-step role assumption
   * const sesClient = await createCustomSESClient();
   * const wraps = new WrapsEmail({ client: sesClient });
   * ```
   */
  client?: SESClient;

  /**
   * Pre-configured S3 client for inbox operations
   * When provided, takes precedence over region/roleArn/credentials for inbox
   */
  s3Client?: S3Client;

  /**
   * S3 bucket name for inbound email storage
   * When provided, enables the inbox API (wraps.inbox.*)
   */
  inboxBucketName?: string;

  /**
   * AWS region for SES (defaults to us-east-1)
   * Not used for `client` when that is provided; the other AWS clients still use it
   */
  region?: string;

  /**
   * AWS credentials (optional - falls back to AWS credential chain)
   * Can be static credentials or a credential provider (e.g., from Vercel OIDC)
   * Not used for `client` when that is provided; the other AWS clients still use it
   */
  credentials?:
    | {
        accessKeyId: string;
        secretAccessKey: string;
        sessionToken?: string;
      }
    | AwsCredentialIdentityProvider;

  /**
   * IAM Role ARN to assume (for OIDC federation or cross-account access)
   * When provided, the SDK will use STS AssumeRole to obtain temporary credentials
   * Ignored if `client` is provided
   */
  roleArn?: string;

  /**
   * Optional role session name for AssumeRole (defaults to 'wraps-email-session')
   * Only used when a role is set (`roleArn` or `AWS_ROLE_ARN`)
   * Ignored if `client` is provided
   */
  roleSessionName?: string;

  /**
   * Custom endpoint for every AWS client the SDK builds (for testing with LocalStack)
   * Not used for `client` when that is provided; the other AWS clients still use it
   */
  endpoint?: string;

  /**
   * DynamoDB table name for email event history
   * When provided, enables the events API (wraps.events.*)
   */
  historyTableName?: string;

  /**
   * Pre-configured DynamoDB DocumentClient for events
   * When provided, takes precedence over region/roleArn/credentials for events
   */
  dynamodbClient?: DynamoDBDocumentClient;

  /**
   * Pre-configured SES v2 client for the suppression list, `sendBatch()`, tenants, and every
   * `send()` that names a `tenant` or runs with `api: 'v2'`
   * When provided, takes precedence over region/roleArn/credentials for those calls
   */
  sesv2Client?: SESv2Client;

  /**
   * Set to `'v2'` to send every `send()` call through the SES v2 API, also without a `tenant`.
   * Templates and the inbox keep using SES v1. Sends through v2 don't use `client`: when you pass
   * your own, pass `sesv2Client` for the same account and region too.
   * Leave it out for the default: SES v1, and v2 only for a `send()` that names a `tenant`.
   */
  api?: 'v2';

  /**
   * Enable signed reply-to threading. When set, callers can pass
   * `conversationId` to `send()` / `sendTemplate()` / etc. to mint a
   * signed reply-to address that the inbound Lambda verifies.
   */
  replyThreading?: ReplyThreadingConfig;
}

export interface EmailAddress {
  email: string;
  name?: string;
}

export interface Attachment {
  filename: string;
  content: Buffer | string; // Buffer or base64 string
  contentType?: string;
  encoding?: 'base64' | 'utf-8';
}

/**
 * Fields shared by every `send()` call, whichever body it carries.
 *
 * Use {@link SendEmailParams} — this interface exists so the body invariants can
 * be expressed as a union on top of it.
 */
export interface SendEmailParamsBase {
  /**
   * Sender email address (must be verified in SES)
   */
  from: string | EmailAddress;

  /**
   * Recipient email address(es)
   */
  to: string | string[] | EmailAddress | EmailAddress[];

  /**
   * CC recipients (optional)
   */
  cc?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * BCC recipients (optional)
   */
  bcc?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Reply-To address (optional)
   */
  replyTo?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Email subject
   */
  subject: string;

  /**
   * Plain text body. Auto-generated from `html` when omitted, and usable on its
   * own as the only body.
   */
  text?: string;

  /**
   * Email attachments (optional)
   */
  attachments?: Attachment[];

  /**
   * SES message tags for categorization and tracking (optional)
   */
  tags?: Record<string, string>;

  /**
   * Custom message headers (optional), e.g. one-click unsubscribe:
   * `{ 'List-Unsubscribe': '<https://…>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }`.
   * Validated before any network call; reserved headers (From, To, Subject, …) are rejected.
   */
  headers?: Record<string, string>;

  /**
   * Configuration set name (for tracking opens, clicks, bounces)
   */
  configurationSetName?: string;

  /**
   * SES tenant to send as (optional). The tenant must exist, and `from`'s domain must be associated
   * with it: see `email.tenants.create()`. A configuration set is optional, but the one the send uses
   * must be associated too, or the send throws `TenantNotReadyError`: `configurationSetName`, or else
   * the default one of `from`'s identity.
   * A key that is present must hold a name: `undefined`, `null` and `''` are refused, so a missing
   * value can't turn into a send outside every tenant.
   */
  tenant?: string;

  /**
   * Opt in to signed reply-to threading. When set (and `replyThreading`
   * is configured on the client), a signed reply-to address is minted for
   * this message and `ReplyToAddresses` is overridden. Cannot be combined
   * with an explicit `replyTo`.
   */
  conversationId?: string;

  /**
   * Optional override for the per-send `sendId`. When omitted, a fresh
   * id is generated. Only meaningful when `conversationId` is set.
   */
  sendId?: string;

  /**
   * Override the token TTL for this send (seconds). `0` = infinite.
   * Only meaningful when `conversationId` is set. Defaults to the
   * `replyThreading.ttlSeconds` value (or 90 days).
   */
  replyTtlSeconds?: number;
}

/**
 * The body of a send. Exactly one primary body is required, and `html` and
 * `react` are mutually exclusive — both invariants were runtime-only before and
 * now fail to compile.
 *
 * - `{ html }` — optionally with `text` for the plain-text part
 * - `{ react }` — a React Email component, rendered to HTML at send time
 * - `{ text }` — plain text only
 */
export type SendEmailBody =
  | {
      /** HTML body. Cannot be combined with `react`. */
      html: string;
      react?: never;
    }
  | {
      /** React.email component. Cannot be combined with `html`. */
      react: React.ReactElement;
      html?: never;
    }
  | {
      /** Plain-text-only send. */
      text: string;
      html?: never;
      react?: never;
    };

/**
 * Parameters for {@link WrapsEmail.send}.
 *
 * A send with no body, or with both `html` and `react`, is a type error —
 * `validateEmailParams()` still enforces both at runtime for JavaScript callers.
 */
export type SendEmailParams = SendEmailParamsBase & SendEmailBody;

export interface SendEmailResult {
  messageId: string;
  requestId: string;
  /**
   * Present when the send was signed for reply threading — mirrors the
   * `conversationId` baked into the reply-to token.
   */
  conversationId?: string;
  /**
   * Present when the send was signed for reply threading — mirrors the
   * `sendId` baked into the reply-to token.
   */
  sendId?: string;
}

export interface SendTemplateParams {
  /**
   * Sender email address (must be verified in SES)
   */
  from: string | EmailAddress;

  /**
   * Recipient email address
   */
  to: string | EmailAddress;

  /**
   * CC recipients (optional)
   */
  cc?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * BCC recipients (optional)
   */
  bcc?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Reply-To address (optional)
   */
  replyTo?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Template name (must exist in your SES account)
   */
  template: string;

  /**
   * Template data for variable substitution
   */
  templateData: Record<string, unknown>;

  /**
   * SES message tags (optional)
   */
  tags?: Record<string, string>;

  /**
   * Configuration set name (optional)
   */
  configurationSetName?: string;

  /**
   * Opt in to signed reply-to threading. See `SendEmailParams.conversationId`.
   */
  conversationId?: string;

  /**
   * Optional override for per-send `sendId`. See `SendEmailParams.sendId`.
   */
  sendId?: string;

  /**
   * Override token TTL for this send (seconds). `0` = infinite.
   */
  replyTtlSeconds?: number;
}

export interface BulkTemplateDestination {
  to: string | EmailAddress;
  templateData: Record<string, unknown>;
  replacementTags?: Record<string, string>;
}

export interface SendBulkTemplateParams {
  /**
   * Sender email address (must be verified in SES)
   */
  from: string | EmailAddress;

  /**
   * Template name (must exist in your SES account)
   */
  template: string;

  /**
   * List of recipients with personalized data (max 50)
   */
  destinations: BulkTemplateDestination[];

  /**
   * Default template data (optional, merged with destination-specific data)
   */
  defaultTemplateData?: Record<string, unknown>;

  /**
   * Reply-To address (optional)
   */
  replyTo?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Default SES message tags (optional)
   */
  tags?: Record<string, string>;

  /**
   * Configuration set name (optional)
   */
  configurationSetName?: string;

  /**
   * Opt in to signed reply-to threading. See `SendEmailParams.conversationId`.
   * Applies to all destinations in the bulk send.
   */
  conversationId?: string;

  /**
   * Optional override for per-send `sendId`.
   */
  sendId?: string;

  /**
   * Override token TTL for this send (seconds). `0` = infinite.
   */
  replyTtlSeconds?: number;
}

export interface SendBulkTemplateResult {
  status: Array<{
    messageId?: string;
    status: 'success' | 'failure';
    error?: string;
  }>;
  requestId: string;
  /**
   * Present when the bulk send was signed for reply threading.
   */
  conversationId?: string;
  /**
   * Present when the bulk send was signed for reply threading.
   */
  sendId?: string;
}

// ============================================================
// Batch sending types (sendBatch)
// ============================================================

export interface BatchEmailEntry {
  /**
   * Recipient email address
   */
  to: string | EmailAddress;

  /**
   * Email subject for this entry
   */
  subject: string;

  /**
   * HTML body (mutually exclusive with 'react')
   *
   * **Note:** Literal `{{` and `}}` in HTML content will be interpreted as
   * SES template placeholders. Escape them if needed.
   */
  html?: string;

  /**
   * Plain text body (optional)
   */
  text?: string;

  /**
   * React.email component (mutually exclusive with 'html')
   */
  react?: React.ReactElement;

  /**
   * Per-entry SES message tags (replaces default tags for this entry)
   */
  tags?: Record<string, string>;
}

export interface SendBatchParams {
  /**
   * Sender email address (must be verified in SES)
   */
  from: string | EmailAddress;

  /**
   * List of recipients with unique content (max 100)
   */
  entries: BatchEmailEntry[];

  /**
   * Reply-To address (optional, shared across all entries)
   */
  replyTo?: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Default SES message tags (optional, can be overridden per entry)
   */
  tags?: Record<string, string>;

  /**
   * Configuration set name (optional)
   */
  configurationSetName?: string;

  /**
   * SES tenant to send the whole batch as (optional). One tenant per call: an entry can't have its
   * own. A key that is present must hold a name.
   */
  tenant?: string;
}

export interface BatchEntryResult {
  /** Index of the entry in the original entries array */
  index: number;

  /** SES message ID (present on success) */
  messageId?: string;

  /** Whether this entry was sent successfully */
  status: 'success' | 'failure';

  /** Error message (present on failure) */
  error?: string;

  /** Set when the batch failed because of its tenant. `error` is then safe to show a customer. */
  code?: TenantErrorCode;
}

export interface SendBatchResult {
  /** Per-entry results in the same order as the input entries */
  results: BatchEntryResult[];

  /** Number of entries sent successfully */
  successCount: number;

  /** Number of entries that failed */
  failureCount: number;
}

export interface CreateTemplateParams {
  /**
   * Template name (unique identifier)
   */
  name: string;

  /**
   * Email subject (supports {{variable}} syntax)
   */
  subject: string;

  /**
   * HTML body (supports {{variable}} syntax)
   */
  html: string;

  /**
   * Plain text body (optional, supports {{variable}} syntax)
   */
  text?: string;
}

export interface CreateTemplateFromReactParams {
  /**
   * Template name (unique identifier)
   */
  name: string;

  /**
   * Email subject (supports {{variable}} syntax)
   */
  subject: string;

  /**
   * React component (should use {{variable}} for SES placeholders)
   */
  react: React.ReactElement;
}

export interface UpdateTemplateParams {
  /**
   * Template name to update
   */
  name: string;

  /**
   * New subject (optional, supports {{variable}} syntax)
   */
  subject?: string;

  /**
   * New HTML body (optional, supports {{variable}} syntax)
   */
  html?: string;

  /**
   * New text body (optional, supports {{variable}} syntax)
   */
  text?: string;
}

export interface TemplateMetadata {
  name: string;
  subject?: string;
  createdTimestamp: Date;
}

export interface Template {
  name: string;
  subject: string;
  htmlPart?: string;
  textPart?: string;
  createdTimestamp: Date;
}

// ============================================================
// Inbox types (inbound email)
// ============================================================

export interface InboxEmailAddress {
  address: string;
  name: string;
}

export interface InboxAttachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  s3Key: string;
  contentDisposition?: 'attachment' | 'inline';
  cid?: string | null;
}

export interface InboxEmail {
  emailId: string;
  messageId: string;
  from: InboxEmailAddress;
  to: InboxEmailAddress[];
  cc: InboxEmailAddress[];
  subject: string;
  date: string;
  html: string | null;
  htmlTruncated: boolean;
  text: string | null;
  // biome-ignore lint/suspicious/noExplicitAny: mailparser returns nested objects for some headers (e.g. list)
  headers: Record<string, any>;
  attachments: InboxAttachment[];
  spamVerdict: string | null;
  virusVerdict: string | null;
  rawS3Key: string;
  receivedAt: string;
  /**
   * SMTP envelope recipients SES delivered this message to (lowercased, Bcc included), limited to
   * addresses this deployment receives for. Absent for mail received before the deployment was
   * upgraded; absent means unknown, not none.
   */
  envelopeRecipients?: string[];
}

export interface InboxEmailSummary {
  emailId: string;
  key: string;
  lastModified: Date;
  size: number;
}

export interface InboxListOptions {
  maxResults?: number;
  continuationToken?: string;
}

export interface InboxListResult {
  emails: InboxEmailSummary[];
  nextToken?: string;
}

export interface InboxGetAttachmentOptions {
  expiresIn?: number;
}

export interface InboxForwardOptions {
  /**
   * Recipient(s) to forward to
   */
  to: string | string[] | EmailAddress | EmailAddress[];

  /**
   * Sender address for the forwarded email (must be verified in SES)
   */
  from: string | EmailAddress;

  /**
   * If true (default), forward the raw MIME with rewritten headers.
   * If false, wrap the original content in a new message with a forwarded banner.
   */
  passthrough?: boolean;

  /**
   * Subject prefix (default: "Fwd:" for wrapped mode)
   */
  addPrefix?: string;

  /**
   * Prepended text body (wrapped mode only)
   */
  text?: string;

  /**
   * Prepended HTML body (wrapped mode only)
   */
  html?: string;
}

export interface InboxReplyOptions {
  /**
   * Sender address for the reply (must be verified in SES)
   */
  from: string | EmailAddress;

  /**
   * Plain text reply body
   */
  text?: string;

  /**
   * HTML reply body
   */
  html?: string;

  /**
   * Attachments to include in the reply
   */
  attachments?: Attachment[];
}

// ============================================================
// Email Events types (event history from DynamoDB)
// ============================================================

export interface EmailEvent {
  type: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

export interface EmailStatus {
  messageId: string;
  from: string;
  to: string[];
  subject: string;
  /** Derived from the latest event: sent → delivered → opened → clicked, or bounced/complained/suppressed */
  status: 'sent' | 'delivered' | 'bounced' | 'complained' | 'suppressed' | 'opened' | 'clicked';
  sentAt: number;
  lastEventAt: number;
  events: EmailEvent[];
}

export interface EmailListOptions {
  /** Required. The AWS account ID for GSI query. */
  accountId: string;
  /** Only events after this time */
  startTime?: Date;
  /** Only events before this time */
  endTime?: Date;
  /** Max *messages* returned per page — not events (default 50) */
  maxResults?: number;
  /** Pagination token from previous response */
  continuationToken?: string;
}

export interface EmailListResult {
  emails: EmailStatus[];
  nextToken?: string;
}

// ============================================================
// Suppression List types
// ============================================================

export type SuppressionReason = 'BOUNCE' | 'COMPLAINT';

export interface SuppressionEntry {
  email: string;
  reason: SuppressionReason;
  lastUpdated: Date;
  messageId?: string;
  feedbackId?: string;
}

export interface SuppressionListOptions {
  /** Read this tenant's own list instead of the account's. A key that is present must hold a name. */
  tenant?: string;
  /** Filter by reason */
  reason?: SuppressionReason;
  /** Only entries added after this date */
  startDate?: Date;
  /** Only entries added before this date */
  endDate?: Date;
  /** Max results per page (default 100, max 1000) */
  maxResults?: number;
  /** Pagination token from previous response */
  continuationToken?: string;
}

export interface SuppressionListResult {
  entries: SuppressionEntry[];
  nextToken?: string;
}

/**
 * A recipient's suppression history, read from the user's own
 * `wraps-email-history` table. Records that the address has said no at some
 * point. It is not current SES suppression state; use `suppression.get()` for that.
 */
export interface SuppressionHistoryEntry {
  email: string;
  /** Cause of the most recent event. */
  reason: 'bounce' | 'complaint' | 'validation';
  source: string;
  /** Most recent suppression event. */
  suppressedAt: Date;
  /** First suppression event seen for this address. */
  firstSuppressedAt: Date;
  /** Bounce subtype or complaint feedback type. */
  detail?: string;
  feedbackId?: string;
}

// ============================================================
// Tenant types
// ============================================================

/** When Amazon may pause a tenant by itself: `strict` pauses sooner, `none` never does. */
export type TenantPausePolicy = 'standard' | 'strict' | 'none';

export interface Tenant {
  name: string;
  /** Amazon's id. Unique, and never reused for a later tenant with the same name. */
  id: string;
  arn: string;
  createdAt: Date;
  status: 'active' | 'paused';
  /**
   * Who paused it: `you` (a manual pause, from this SDK or the AWS console), `policy` (the tenant's
   * own `pausePolicy`) or `amazon` (AWS Trust & Safety; `resume()` can't undo it).
   * `null` when it isn't paused.
   */
  pausedBy: 'you' | 'policy' | 'amazon' | null;
  /** Amazon's text for the pause. It can hold AWS account details. */
  pauseReason: string | null;
  /** `null` when the tenant has a policy this SDK doesn't know. */
  pausePolicy: TenantPausePolicy | null;
  /**
   * Whose suppression list applies. `null` when Amazon didn't report it: the tenant then uses the
   * account's list, or the installed `@aws-sdk/client-sesv2` is older than 3.1057.0 and can't tell.
   */
  suppression: 'tenant' | 'account' | null;
  /** Domains and addresses this tenant may send from. */
  identities: string[];
  /** Configuration sets this tenant may send with. */
  configurationSets: string[];
  /** True when the tenant has the tag `ManagedBy: wraps`. `delete()` needs it. */
  managedByWraps: boolean;
}

export interface CreateTenantOptions {
  /**
   * 1 to 64 letters, digits, `-` and `_`, used exactly as given. Use an id you never reuse: a deleted
   * name can be made again with a clean record.
   */
  name: string;
  /**
   * Verified domains or addresses this tenant may send from, at least one. Each one's own default
   * configuration set is associated too. SES does not check which address on a domain is used, so
   * check `from` yourself when tenants share a domain.
   */
  identities: string[];
  /**
   * More configuration sets this tenant may send with, besides each identity's default one. A set is
   * optional, but a send that uses one that isn't associated throws `TenantNotReadyError`.
   */
  configurationSets?: string[];
  /** Default for a new tenant: `standard`. Left out, an existing tenant keeps its policy. */
  pausePolicy?: TenantPausePolicy;
  /**
   * `tenant` (default) gives a new tenant its own suppression list, and Amazon then ignores the
   * account's list for it. `account` shares the account's list. An existing tenant keeps its setting.
   */
  suppression?: 'tenant' | 'account';
  /** Take over an existing tenant without a `ManagedBy` tag, by adding `ManagedBy: wraps`. */
  adopt?: boolean;
}

export interface CreateTenantResult {
  tenant: Tenant;
  /** False when the tenant existed already. */
  created: boolean;
}

export interface TenantSummary {
  name: string;
  id: string;
  arn: string;
  createdAt: Date;
  /** `null` when the installed `@aws-sdk/client-sesv2` is too old to report it. */
  status: 'active' | 'paused' | null;
}

export interface TenantListOptions {
  /** Only paused tenants. No other status can be filtered on. */
  status?: 'paused';
  /** Max tenants per page. Amazon picks the page size when it is left out. */
  maxResults?: number;
  /** Pagination token from the previous page. */
  nextToken?: string;
}

export interface TenantListResult {
  tenants: TenantSummary[];
  nextToken?: string;
}
