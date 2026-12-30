import { SESError } from './errors';

/** Why SES refused a tenant's email, as `sendBatch()` reports it on each entry. */
export type TenantErrorCode = 'tenant_paused' | 'tenant_not_ready' | 'tenant_not_found';

interface TenantErrorDetails {
  code: string;
  requestId: string;
  tenant?: string;
  cause?: unknown;
}

/**
 * Sending is paused for this tenant. Other tenants keep sending.
 *
 * `message` is this SDK's own text and holds no AWS account details. Amazon's text, which does, is
 * in `cause`.
 */
export class TenantPausedError extends SESError {
  /** The tenant name the caller passed, when there was one. */
  public readonly tenant?: string;
  /** The underlying AWS error. It can hold the AWS account number and ARNs. */
  public readonly cause?: unknown;

  constructor(message: string, details: TenantErrorDetails) {
    super(message, details.code, details.requestId, false);
    this.name = 'TenantPausedError';
    this.tenant = details.tenant;
    this.cause = details.cause;
  }
}

/**
 * The sending domain or the configuration set is not associated with this tenant.
 *
 * `message` is this SDK's own text and holds no AWS account details. Amazon's text, which does, is
 * in `cause`.
 */
export class TenantNotReadyError extends SESError {
  /** The tenant name the caller passed, when there was one. */
  public readonly tenant?: string;
  /** The underlying AWS error. It can hold the AWS account number and ARNs. */
  public readonly cause?: unknown;

  constructor(message: string, details: TenantErrorDetails) {
    super(message, details.code, details.requestId, false);
    this.name = 'TenantNotReadyError';
    this.tenant = details.tenant;
    this.cause = details.cause;
  }
}

/**
 * There is no tenant with this name in the AWS account and region used.
 *
 * `message` is this SDK's own text and holds no AWS account details. Amazon's text, which does, is
 * in `cause`.
 */
export class TenantNotFoundError extends SESError {
  /** The tenant name the caller passed, when there was one. */
  public readonly tenant?: string;
  /** The underlying AWS error. It can hold the AWS account number and ARNs. */
  public readonly cause?: unknown;

  constructor(message: string, details: TenantErrorDetails) {
    super(message, details.code, details.requestId, false);
    this.name = 'TenantNotFoundError';
    this.tenant = details.tenant;
    this.cause = details.cause;
  }
}

/**
 * Decide from Amazon's error name and the start of its text whether a tenant is the cause. Only the
 * start is matched: a sender in front of SES may write its own text after it.
 */
export function classifyTenantFailure(name: string, message: string): TenantErrorCode | null {
  if (name === 'MessageRejected' && message.startsWith('Sending disabled for')) {
    // SES uses the same text for a paused configuration set or identity.
    return /:(configuration-set|identity)\//.test(message) ? null : 'tenant_paused';
  }
  if (
    name === 'AccessDeniedException' &&
    message.startsWith('Tenant not associated with resources')
  ) {
    return 'tenant_not_ready';
  }
  // NotFoundException also covers a missing configuration set. A send says "Tenant <name> for
  // AwsAccountId <id> not found."; the block list calls say "The requested tenant <<name>> does not
  // exist." (the name between angle brackets).
  if (
    name === 'NotFoundException' &&
    (/^Tenant .*not found/s.test(message) ||
      /^The requested tenant <.*> does not exist\./s.test(message))
  ) {
    return 'tenant_not_found';
  }
  return null;
}

/**
 * Turn an AWS error into one of the three tenant errors, or `null` when a tenant is not the cause.
 *
 * @param tenant - The name the caller passed. It is never read from Amazon's text.
 */
export function toTenantError(
  error: unknown,
  tenant?: string
): TenantPausedError | TenantNotReadyError | TenantNotFoundError | null {
  const err = error as {
    name?: unknown;
    message?: unknown;
    $metadata?: { requestId?: string };
  } | null;
  if (typeof err?.name !== 'string' || typeof err.message !== 'string') return null;

  const details = {
    code: err.name,
    requestId: err.$metadata?.requestId || 'unknown',
    tenant,
    cause: error,
  };
  switch (classifyTenantFailure(err.name, err.message)) {
    case 'tenant_paused':
      return new TenantPausedError(
        tenant ? `Sending is paused for tenant "${tenant}".` : 'Sending is paused for this tenant.',
        details
      );
    case 'tenant_not_ready':
      return new TenantNotReadyError(
        `${tenant ? `Tenant "${tenant}"` : 'This tenant'} is not set up to send from this domain or with this configuration set.`,
        details
      );
    case 'tenant_not_found':
      return new TenantNotFoundError(
        tenant ? `Tenant "${tenant}" was not found.` : 'This tenant was not found.',
        details
      );
    default:
      return null;
  }
}
