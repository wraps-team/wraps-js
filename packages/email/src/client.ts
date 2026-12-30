import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import {
  CreateTemplateCommand,
  DeleteTemplateCommand,
  GetTemplateCommand,
  ListTemplatesCommand,
  type SESClient,
  SendBulkTemplatedEmailCommand,
  SendEmailCommand,
  SendRawEmailCommand,
  SendTemplatedEmailCommand,
  UpdateTemplateCommand,
} from '@aws-sdk/client-ses';
import { SESv2Client, SendEmailCommand as SendEmailV2Command } from '@aws-sdk/client-sesv2';
import { SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { sendBatch as sendBatchImpl } from './batch';
import { isUnverifiedIdentityError, mapAwsSdkError, ValidationError } from './errors';
import { WrapsEmailEvents } from './events';
import { WrapsInbox } from './inbox';
import { renderReactEmail } from './react';
import { WrapsReplyThreading } from './reply-threading';
import { WrapsEmailSuppression } from './suppression';
import { toTenantError } from './tenant-errors';
import { WrapsEmailTenants } from './tenants';
import type {
  CreateTemplateFromReactParams,
  CreateTemplateParams,
  EmailAddress,
  SendBatchParams,
  SendBatchResult,
  SendBulkTemplateParams,
  SendBulkTemplateResult,
  SendEmailParams,
  SendEmailResult,
  SendTemplateParams,
  Template,
  TemplateMetadata,
  UpdateTemplateParams,
  WrapsEmailConfig,
} from './types';
import {
  baseClientConfig,
  createSESClient,
  type RegionProvider,
  resolveCredentials,
  resolveRegion,
} from './utils/credentials';
import { MAX_SIMPLE_HEADERS, validateCustomHeaders } from './utils/headers';
import { htmlToPlainText } from './utils/html-to-text';
import { buildRawEmailMessage } from './utils/mime';
import { buildSimpleEmailInput, type SimpleEmailParts } from './utils/simple-content';
import { readTenant, refuseTenant } from './utils/tenant-name';
import {
  extractEmail,
  normalizeEmailAddress,
  normalizeEmailAddresses,
  validateEmailParams,
} from './utils/validation';
import { guardRequest, hasTenantName, NEEDS_NEWER } from './utils/wire-guard';

const TEMPLATE_TENANT =
  'Templates do not support `tenant`: they use SES v1, which has no tenants. Use send() or sendBatch().';

export class WrapsEmail {
  private sesClient: SESClient;
  private sesv2Client: SESv2Client;

  /**
   * Inbox for reading inbound emails
   * Only available when inboxBucketName is configured
   */
  public readonly inbox: WrapsInbox | null;

  /**
   * Email event history from DynamoDB
   * Only available when historyTableName is configured
   */
  public readonly events: WrapsEmailEvents | null;

  /**
   * Suppression list management (SES v2)
   * Always available when credentials are configured
   */
  public readonly suppression: WrapsEmailSuppression;

  /**
   * Tenant management (SES v2): one tenant per customer you send for
   * Always available when credentials are configured
   */
  public readonly tenants: WrapsEmailTenants;

  /**
   * Signed reply-to threading
   * Only available when `replyThreading` is configured
   */
  public readonly replyThreading: WrapsReplyThreading | null;

  /**
   * Constructor-level `replyDomain` override, preserved so per-send
   * resolution can honor it without re-reading config.
   */
  private readonly replyDomainOverride: string | undefined;

  /** `'v2'` sends every `send()` through SES v2, also without a tenant. */
  private readonly api: WrapsEmailConfig['api'];

  /** Clients this instance created itself and is responsible for closing. */
  private readonly ownedClients: Array<{ destroy(): void }> = [];

  /**
   * Region resolution shared by every client this instance builds, so the
   * profile/IMDS legs of the chain are walked at most once.
   */
  private readonly region: RegionProvider;

  /**
   * Template management methods
   */
  public readonly templates: {
    create: (params: CreateTemplateParams) => Promise<void>;
    createFromReact: (params: CreateTemplateFromReactParams) => Promise<void>;
    update: (params: UpdateTemplateParams) => Promise<void>;
    get: (name: string) => Promise<Template>;
    list: () => Promise<TemplateMetadata[]>;
    delete: (name: string) => Promise<void>;
  };

  constructor(config: WrapsEmailConfig = {}) {
    if (config.api !== undefined && config.api !== 'v2') {
      throw new ValidationError(
        `Invalid \`api\`: ${JSON.stringify(config.api)}. Use 'v2', or leave it out.`,
        'api'
      );
    }
    this.api = config.api;
    this.region = resolveRegion(config.region);
    this.sesClient = createSESClient(config, this.region);

    // One value for the S3, DynamoDB, SES v2 and SSM clients, resolved only if
    // at least one of them is built here.
    let shared: { credentials?: ReturnType<typeof resolveCredentials> } | undefined;
    const sharedCredentials = () => {
      if (!shared) {
        const credentials = resolveCredentials(config);
        shared = credentials ? { credentials } : {};
      }
      return shared;
    };

    // Initialize inbox if bucket name provided
    if (config.inboxBucketName) {
      if (config.s3Client) {
        this.inbox = new WrapsInbox(config.s3Client, config.inboxBucketName, this.sesClient);
      } else {
        const s3Config: Record<string, unknown> = {
          ...baseClientConfig(this.region),
          ...sharedCredentials(),
        };
        if (config.endpoint) {
          s3Config.endpoint = config.endpoint;
        }
        const s3Client = new S3Client(s3Config);
        this.ownedClients.push(s3Client);
        this.inbox = new WrapsInbox(s3Client, config.inboxBucketName, this.sesClient);
      }
    } else {
      this.inbox = null;
    }

    // Initialize events API (requires historyTableName)
    if (config.historyTableName) {
      if (config.dynamodbClient) {
        this.events = new WrapsEmailEvents(config.dynamodbClient, config.historyTableName);
      } else {
        const dynamoConfig: Record<string, unknown> = {
          ...baseClientConfig(this.region),
          ...sharedCredentials(),
        };
        if (config.endpoint) {
          dynamoConfig.endpoint = config.endpoint;
        }
        const ddbClient = new DynamoDBClient(dynamoConfig);
        this.ownedClients.push(ddbClient);
        const docClient = DynamoDBDocumentClient.from(ddbClient, {
          marshallOptions: { removeUndefinedValues: true },
        });
        this.events = new WrapsEmailEvents(docClient, config.historyTableName);
      }
    } else {
      this.events = null;
    }

    // Initialize SES v2 client (used by suppression, tenants, batch and sends as a tenant)
    if (config.sesv2Client) {
      this.sesv2Client = config.sesv2Client;
    } else {
      const sesv2Config: Record<string, unknown> = {
        ...baseClientConfig(this.region),
        ...sharedCredentials(),
      };
      if (config.endpoint) {
        sesv2Config.endpoint = config.endpoint;
      }
      this.sesv2Client = new SESv2Client(sesv2Config);
    }
    this.suppression = new WrapsEmailSuppression(this.sesv2Client);
    this.tenants = new WrapsEmailTenants(this.sesv2Client);

    // Initialize reply threading if configured
    this.replyDomainOverride = config.replyThreading?.replyDomain;
    if (config.replyThreading) {
      let ssmClient = config.replyThreading.ssmClient;
      if (!ssmClient) {
        const ssmConfig: Record<string, unknown> = {
          ...baseClientConfig(this.region),
          ...sharedCredentials(),
        };
        if (config.endpoint) {
          ssmConfig.endpoint = config.endpoint;
        }
        ssmClient = new SSMClient(ssmConfig);
        this.ownedClients.push(ssmClient);
      }
      this.replyThreading = new WrapsReplyThreading({
        ssmClient: ssmClient as NonNullable<typeof ssmClient>,
        parameterPrefix: config.replyThreading.parameterPrefix ?? '/wraps/email/reply-secret/',
        cacheTtlMs: config.replyThreading.cacheTtlMs,
        defaultTtlSeconds: config.replyThreading.ttlSeconds,
        defaultReplyDomainOverride: config.replyThreading.replyDomain,
      });
    } else {
      this.replyThreading = null;
    }

    // Initialize templates namespace
    this.templates = {
      create: this.createTemplate.bind(this),
      createFromReact: this.createTemplateFromReact.bind(this),
      update: this.updateTemplate.bind(this),
      get: this.getTemplate.bind(this),
      list: this.listTemplates.bind(this),
      delete: this.deleteTemplate.bind(this),
    };
  }

  /**
   * Send a single email through SES.
   *
   * Exactly one primary body is required — `html`, `react`, or `text` — and the
   * type rejects both "no body" and `html` + `react` together at compile time.
   * A plain-text part is auto-generated from `html` when `text` is omitted.
   * Passing `attachments` or `headers` switches to `SendRawEmail` transparently.
   * Naming a `tenant`, or `api: 'v2'` on the client, sends through SES v2 `SendEmail` instead, which
   * takes attachments and up to 15 custom headers.
   *
   * @param params - Sender, recipients, subject, and body. See {@link SendEmailParams}.
   * @returns The SES `messageId` and `requestId`, plus `conversationId` /
   *   `sendId` when the send was signed for reply threading.
   * @throws {ValidationError} Before any network call, when a field is missing
   *   or an address is malformed. `error.field` names the offender.
   * @throws {CredentialsError} When the AWS credential chain produced nothing —
   *   nothing was sent. The message lists every way to supply credentials.
   * @throws {SandboxError} When SES rejects the send because an identity is not
   *   verified in the region used. The message separates the two causes: a
   *   region mismatch and the SES sandbox.
   * @throws {TenantPausedError} When sending is paused for the tenant.
   * @throws {TenantNotReadyError} When the domain or the configuration set is not associated with
   *   the tenant.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {SESError} For every other SES failure, carrying `code`,
   *   `requestId`, and `retryable`.
   *
   * @example
   * ```typescript
   * import { WrapsEmail, SandboxError } from '@wraps.dev/email';
   *
   * // Region comes from AWS_REGION when not passed explicitly.
   * const email = new WrapsEmail();
   *
   * try {
   *   const result = await email.send({
   *     from: 'hello@yourdomain.com',
   *     to: 'user@example.com',
   *     subject: 'Welcome!',
   *     html: '<h1>Hello</h1>',
   *   });
   *   console.log(result.messageId);
   * } catch (error) {
   *   if (error instanceof SandboxError) {
   *     // Sandboxed accounts can still prove the pipeline works:
   *     // send to success@simulator.amazonses.com.
   *     console.error(error.message);
   *   }
   * }
   * ```
   */
  async send(params: SendEmailParams): Promise<SendEmailResult> {
    const tenant = readTenant(params);
    const useV2 = tenant !== undefined || this.api === 'v2';

    // Validate parameters
    validateEmailParams(params);

    // Validate custom headers before any network call; passing them switches
    // an SES v1 send to the raw-MIME path below.
    const customHeaders = params.headers
      ? validateCustomHeaders(params.headers, useV2 ? MAX_SIMPLE_HEADERS : undefined)
      : undefined;

    // Resolve reply-to (signed token when conversationId is set)
    const replyToResolved = await this.resolveReplyTo({
      from: params.from,
      replyTo: params.replyTo,
      conversationId: params.conversationId,
      sendId: params.sendId,
      replyTtlSeconds: params.replyTtlSeconds,
    });

    // Handle React.email rendering
    let html = params.html;
    let text = params.text;

    if (params.react) {
      if (params.html) {
        throw new ValidationError('Cannot provide both "html" and "react" parameters');
      }
      const rendered = await renderReactEmail(params.react);
      html = rendered.html;
      text = text || rendered.text;
    }

    // Auto-generate plain text from HTML when not explicitly provided
    if (html && !text) {
      text = htmlToPlainText(html);
    }

    if (useV2) {
      return this.sendV2(
        params,
        {
          html,
          text,
          headers: customHeaders,
          // Unsigned reply-to addresses are formatted from `params.replyTo`.
          signedReplyTo: params.replyTo ? undefined : replyToResolved.replyToAddresses,
          tenant,
        },
        replyToResolved
      );
    }

    // Attachments or custom headers require the raw-MIME path (SendRawEmail);
    // SendEmail has no header field. An empty `headers: {}` is treated as
    // absent, so it doesn't force a send down the raw path for nothing.
    const hasAttachments = params.attachments && params.attachments.length > 0;
    const hasCustomHeaders = customHeaders && customHeaders.length > 0;
    if (hasAttachments || hasCustomHeaders) {
      return this.sendRaw(params, replyToResolved);
    }

    // Build SES SendEmail command
    const command = new SendEmailCommand({
      Source: normalizeEmailAddress(params.from),
      Destination: {
        ToAddresses: normalizeEmailAddresses(params.to),
        CcAddresses: params.cc ? normalizeEmailAddresses(params.cc) : undefined,
        BccAddresses: params.bcc ? normalizeEmailAddresses(params.bcc) : undefined,
      },
      ReplyToAddresses: replyToResolved.replyToAddresses,
      Message: {
        Subject: {
          Data: params.subject,
          Charset: 'UTF-8',
        },
        Body: {
          Html: html
            ? {
                Data: html,
                Charset: 'UTF-8',
              }
            : undefined,
          Text: text
            ? {
                Data: text,
                Charset: 'UTF-8',
              }
            : undefined,
        },
      },
      Tags: params.tags
        ? Object.entries(params.tags).map(([Name, Value]) => ({
            Name,
            Value,
          }))
        : undefined,
      ConfigurationSetName: params.configurationSetName,
    });

    // Send email
    try {
      const response = await this.sesClient.send(command);

      if (!response.MessageId || !response.$metadata.requestId) {
        throw new Error('Invalid response from SES: missing MessageId or requestId');
      }

      const result: SendEmailResult = {
        messageId: response.MessageId,
        requestId: response.$metadata.requestId,
      };
      if (replyToResolved.conversationId) {
        result.conversationId = replyToResolved.conversationId;
        result.sendId = replyToResolved.sendId;
      }
      return result;
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /** Send through SES v2 `SendEmail` with `Content.Simple`. */
  private async sendV2(
    params: SendEmailParams,
    parts: SimpleEmailParts,
    threading: { conversationId?: string; sendId?: string }
  ): Promise<SendEmailResult> {
    const { tenant } = parts;
    const command = new SendEmailV2Command(buildSimpleEmailInput(params, parts));
    if (tenant) {
      guardRequest(command, hasTenantName(tenant), NEEDS_NEWER);
    }

    try {
      const response = await this.sesv2Client.send(command);

      if (!response.MessageId || !response.$metadata.requestId) {
        throw new Error('Invalid response from SES: missing MessageId or requestId');
      }

      const result: SendEmailResult = {
        messageId: response.MessageId,
        requestId: response.$metadata.requestId,
      };
      if (threading.conversationId) {
        result.conversationId = threading.conversationId;
        result.sendId = threading.sendId;
      }
      return result;
    } catch (error) {
      throw toTenantError(error, tenant) ?? (await this.handleSESError(error, this.sesv2Client));
    }
  }

  private async sendRaw(
    params: SendEmailParams,
    preResolvedReplyTo?: {
      replyToAddresses?: string[];
      conversationId?: string;
      sendId?: string;
    }
  ): Promise<SendEmailResult> {
    // Validate attachment count (AWS limit: 10MB total message size, max 500 MIME parts)
    if (params.attachments && params.attachments.length > 100) {
      throw new ValidationError('Maximum 100 attachments allowed per email');
    }

    // Handle React rendering if needed
    let html = params.html;
    let text = params.text;

    if (params.react) {
      if (params.html) {
        throw new ValidationError('Cannot provide both "html" and "react" parameters');
      }
      const rendered = await renderReactEmail(params.react);
      html = rendered.html;
      text = text || rendered.text;
    }

    // Auto-generate plain text from HTML when not explicitly provided
    if (html && !text) {
      text = htmlToPlainText(html);
    }

    // Resolve reply-to (may mint a signed token)
    const replyToResolved =
      preResolvedReplyTo ??
      (await this.resolveReplyTo({
        from: params.from,
        replyTo: params.replyTo,
        conversationId: params.conversationId,
        sendId: params.sendId,
        replyTtlSeconds: params.replyTtlSeconds,
      }));

    // Build raw MIME message
    const rawMessage = buildRawEmailMessage({
      from: params.from,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      replyTo: replyToResolved.replyToAddresses,
      subject: params.subject,
      html,
      text,
      attachments: params.attachments ?? [],
      // An empty `headers: {}` is treated as absent — matches the raw-path
      // trigger in send(), and keeps buildRawEmailMessage from doing a no-op
      // pass over an empty object.
      customHeaders:
        params.headers && Object.keys(params.headers).length > 0 ? params.headers : undefined,
    });

    // Convert to Uint8Array for SES
    const rawMessageData = new TextEncoder().encode(rawMessage);

    // Build SendRawEmail command
    const command = new SendRawEmailCommand({
      RawMessage: {
        Data: rawMessageData,
      },
      Tags: params.tags
        ? Object.entries(params.tags).map(([Name, Value]) => ({
            Name,
            Value,
          }))
        : undefined,
      ConfigurationSetName: params.configurationSetName,
    });

    // Send email
    try {
      const response = await this.sesClient.send(command);

      if (!response.MessageId || !response.$metadata.requestId) {
        throw new Error('Invalid response from SES: missing MessageId or requestId');
      }

      const result: SendEmailResult = {
        messageId: response.MessageId,
        requestId: response.$metadata.requestId,
      };
      if (replyToResolved.conversationId) {
        result.conversationId = replyToResolved.conversationId;
        result.sendId = replyToResolved.sendId;
      }
      return result;
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Resolve the `ReplyToAddresses` for a send, optionally minting a signed
   * reply-to address when `conversationId` is set and reply threading is
   * configured.
   */
  private async resolveReplyTo(params: {
    from: string | EmailAddress;
    replyTo?: string | string[] | EmailAddress | EmailAddress[];
    conversationId?: string;
    sendId?: string;
    replyTtlSeconds?: number;
  }): Promise<{
    replyToAddresses?: string[];
    conversationId?: string;
    sendId?: string;
  }> {
    if (params.replyTo && params.conversationId) {
      throw new ValidationError('replyTo and conversationId cannot both be set', 'conversationId');
    }

    if (params.conversationId && this.replyThreading) {
      // Take the bare address out of "Name <addr>" before reading its domain.
      const fromAddr =
        typeof params.from === 'string' ? extractEmail(params.from) : params.from.email;
      const atIndex = fromAddr.lastIndexOf('@');
      if (atIndex === -1) {
        throw new ValidationError('from address must contain @', 'from');
      }
      const fromDomain = fromAddr.slice(atIndex + 1).toLowerCase();
      const result = await this.replyThreading.generateReplyTo({
        fromDomain,
        replyDomain: this.replyDomainOverride,
        conversationId: params.conversationId,
        sendId: params.sendId,
        ttlSeconds: params.replyTtlSeconds,
      });
      return {
        replyToAddresses: [result.address],
        conversationId: result.conversationId,
        sendId: result.sendId,
      };
    }

    if (params.replyTo) {
      return { replyToAddresses: normalizeEmailAddresses(params.replyTo) };
    }
    return {};
  }

  /**
   * Resolve the region a client actually sends to. Errors name it, so an
   * identity verified in another region is distinguishable from a sandbox block.
   */
  private async resolvedRegion(client: SESClient | SESv2Client): Promise<string | undefined> {
    try {
      return await client.config.region();
    } catch {
      return undefined;
    }
  }

  private async handleSESError(
    error: unknown,
    client: SESClient | SESv2Client = this.sesClient
  ): Promise<Error> {
    // Only the unverified-identity guidance names the region, and resolving it
    // can walk to IMDS. Skip that work for every other failure — including the
    // credential error that is the most common first-run outcome.
    const region = isUnverifiedIdentityError(error) ? await this.resolvedRegion(client) : undefined;
    return mapAwsSdkError(error, 'SES request failed', { region });
  }

  /**
   * Send email using an SES template
   */
  async sendTemplate(params: SendTemplateParams): Promise<SendEmailResult> {
    refuseTenant(params, 'tenant', TEMPLATE_TENANT);

    const replyToResolved = await this.resolveReplyTo({
      from: params.from,
      replyTo: params.replyTo,
      conversationId: params.conversationId,
      sendId: params.sendId,
      replyTtlSeconds: params.replyTtlSeconds,
    });

    const toAddresses: (string | EmailAddress)[] = Array.isArray(params.to)
      ? params.to
      : [params.to];
    const command = new SendTemplatedEmailCommand({
      Source: normalizeEmailAddress(params.from),
      Destination: {
        ToAddresses: normalizeEmailAddresses(toAddresses),
        CcAddresses: params.cc ? normalizeEmailAddresses(params.cc) : undefined,
        BccAddresses: params.bcc ? normalizeEmailAddresses(params.bcc) : undefined,
      },
      ReplyToAddresses: replyToResolved.replyToAddresses,
      Template: params.template,
      TemplateData: JSON.stringify(params.templateData),
      Tags: params.tags
        ? Object.entries(params.tags).map(([Name, Value]) => ({
            Name,
            Value,
          }))
        : undefined,
      ConfigurationSetName: params.configurationSetName,
    });

    try {
      const response = await this.sesClient.send(command);

      if (!response.MessageId || !response.$metadata.requestId) {
        throw new Error('Invalid response from SES: missing MessageId or requestId');
      }

      const result: SendEmailResult = {
        messageId: response.MessageId,
        requestId: response.$metadata.requestId,
      };
      if (replyToResolved.conversationId) {
        result.conversationId = replyToResolved.conversationId;
        result.sendId = replyToResolved.sendId;
      }
      return result;
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Send bulk emails using an SES template (up to 50 recipients)
   */
  async sendBulkTemplate(params: SendBulkTemplateParams): Promise<SendBulkTemplateResult> {
    refuseTenant(params, 'tenant', TEMPLATE_TENANT);
    for (const [i, destination] of params.destinations.entries()) {
      refuseTenant(destination, `destinations[${i}].tenant`, TEMPLATE_TENANT);
    }

    if (params.destinations.length > 50) {
      throw new ValidationError('Maximum 50 destinations allowed per bulk send');
    }

    const replyToResolved = await this.resolveReplyTo({
      from: params.from,
      replyTo: params.replyTo,
      conversationId: params.conversationId,
      sendId: params.sendId,
      replyTtlSeconds: params.replyTtlSeconds,
    });

    const command = new SendBulkTemplatedEmailCommand({
      Source: normalizeEmailAddress(params.from),
      ReplyToAddresses: replyToResolved.replyToAddresses,
      Template: params.template,
      DefaultTemplateData: params.defaultTemplateData
        ? JSON.stringify(params.defaultTemplateData)
        : undefined,
      Destinations: params.destinations.map((dest) => {
        const destToAddresses: (string | EmailAddress)[] = Array.isArray(dest.to)
          ? dest.to
          : [dest.to];
        return {
          Destination: {
            ToAddresses: normalizeEmailAddresses(destToAddresses),
          },
          ReplacementTemplateData: JSON.stringify(dest.templateData),
          ReplacementTags: dest.replacementTags
            ? Object.entries(dest.replacementTags).map(([Name, Value]) => ({
                Name,
                Value,
              }))
            : undefined,
        };
      }),
      DefaultTags: params.tags
        ? Object.entries(params.tags).map(([Name, Value]) => ({
            Name,
            Value,
          }))
        : undefined,
      ConfigurationSetName: params.configurationSetName,
    });

    try {
      const response = await this.sesClient.send(command);

      if (!response.Status || !response.$metadata.requestId) {
        throw new Error('Invalid response from SES: missing Status or requestId');
      }

      const result: SendBulkTemplateResult = {
        status: response.Status.map((s) => ({
          messageId: s.MessageId,
          status: s.Status as 'success' | 'failure',
          error: s.Error,
        })),
        requestId: response.$metadata.requestId,
      };
      if (replyToResolved.conversationId) {
        result.conversationId = replyToResolved.conversationId;
        result.sendId = replyToResolved.sendId;
      }
      return result;
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Send batch emails with unique content per recipient (max 100 entries).
   *
   * Unlike `sendBulkTemplate()` which requires a pre-created SES template,
   * `sendBatch()` lets you provide different subject/html/text per recipient
   * inline without creating a template first.
   *
   * Uses SES v2 `SendBulkEmailCommand` with inline template content.
   *
   * **Note:** Literal `{{` and `}}` in HTML content will be interpreted as
   * SES template placeholders.
   *
   * @param params - Sender, entries, and optional `tenant`: one tenant for the whole batch.
   * @returns One result per entry. A failure caused by the tenant has a `code`.
   * @throws {ValidationError} On an empty, oversized or malformed `entries` array, or a `tenant`
   *   without a value or on a single entry.
   * @throws {CredentialsError} When the AWS credential chain produced nothing.
   *
   * @example
   * ```typescript
   * const result = await wraps.sendBatch({
   *   from: 'hello@example.com',
   *   entries: [
   *     { to: 'alice@example.com', subject: 'Hi Alice', html: '<p>Hello Alice!</p>' },
   *     { to: 'bob@example.com', subject: 'Hi Bob', html: '<p>Hello Bob!</p>' },
   *   ],
   * });
   * console.log(result.successCount); // 2
   * ```
   */
  async sendBatch(params: SendBatchParams): Promise<SendBatchResult> {
    return sendBatchImpl(this.sesv2Client, params);
  }

  /**
   * Create a new SES template
   */
  private async createTemplate(params: CreateTemplateParams): Promise<void> {
    const command = new CreateTemplateCommand({
      Template: {
        TemplateName: params.name,
        SubjectPart: params.subject,
        HtmlPart: params.html,
        TextPart: params.text,
      },
    });

    try {
      await this.sesClient.send(command);
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Create template from React.email component
   */
  private async createTemplateFromReact(params: CreateTemplateFromReactParams): Promise<void> {
    const { html, text } = await renderReactEmail(params.react);

    await this.createTemplate({
      name: params.name,
      subject: params.subject,
      html,
      text,
    });
  }

  /**
   * Update an existing SES template
   */
  private async updateTemplate(params: UpdateTemplateParams): Promise<void> {
    const command = new UpdateTemplateCommand({
      Template: {
        TemplateName: params.name,
        SubjectPart: params.subject,
        HtmlPart: params.html,
        TextPart: params.text,
      },
    });

    try {
      await this.sesClient.send(command);
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Get template details
   */
  private async getTemplate(name: string): Promise<Template> {
    const command = new GetTemplateCommand({
      TemplateName: name,
    });

    try {
      const response = await this.sesClient.send(command);

      if (!response.Template?.TemplateName || !response.Template.SubjectPart) {
        throw new Error('Invalid template response from SES: missing template data');
      }

      return {
        name: response.Template.TemplateName,
        subject: response.Template.SubjectPart,
        htmlPart: response.Template.HtmlPart,
        textPart: response.Template.TextPart,
        createdTimestamp: new Date(), // SES doesn't return timestamp in GetTemplate
      };
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * List all templates
   */
  private async listTemplates(): Promise<TemplateMetadata[]> {
    const command = new ListTemplatesCommand({
      MaxItems: 100, // Can be paginated if needed
    });

    try {
      const response = await this.sesClient.send(command);

      return (response.TemplatesMetadata || [])
        .filter((t) => t.Name && t.CreatedTimestamp)
        .map((t) => ({
          name: t.Name as string,
          createdTimestamp: t.CreatedTimestamp as Date,
        }));
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Delete a template
   */
  private async deleteTemplate(name: string): Promise<void> {
    const command = new DeleteTemplateCommand({
      TemplateName: name,
    });

    try {
      await this.sesClient.send(command);
    } catch (error) {
      throw await this.handleSESError(error);
    }
  }

  /**
   * Close the SES client and clean up resources
   */
  destroy(): void {
    this.sesClient.destroy();
    this.sesv2Client.destroy();
    for (const client of this.ownedClients) {
      client.destroy();
    }
  }
}
