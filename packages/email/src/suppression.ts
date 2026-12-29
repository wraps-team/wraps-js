import type { SESv2Client } from '@aws-sdk/client-sesv2';
import {
  DeleteSuppressedDestinationCommand,
  GetSuppressedDestinationCommand,
  ListSuppressedDestinationsCommand,
  PutSuppressedDestinationCommand,
} from '@aws-sdk/client-sesv2';
import { isUnverifiedIdentityError, mapAwsSdkError, ValidationError } from './errors';
import { toTenantError } from './tenant-errors';
import type {
  SuppressionEntry,
  SuppressionListOptions,
  SuppressionListResult,
  SuppressionReason,
} from './types';
import { readTenant } from './utils/tenant-name';
import { guardRequest, hasTenantName, NEEDS_3_1057 } from './utils/wire-guard';

const tenantName = (tenant: string | undefined) => (tenant ? { TenantName: tenant } : {});

/** With a tenant, make sure the command can't go out as one for the account's list. */
function forTenant<T extends Parameters<typeof guardRequest>[0]>(
  command: T,
  tenant: string | undefined
): T {
  return tenant ? guardRequest(command, hasTenantName(tenant), NEEDS_3_1057) : command;
}

export class WrapsEmailSuppression {
  constructor(private client: SESv2Client) {}

  /**
   * Check if an email is on the suppression list: the account's, or one tenant's own.
   *
   * @param email - The address to look up.
   * @param options.tenant - Read this tenant's list instead of the account's.
   * @returns The entry, or `null` when the address is not on the list.
   * @throws {ValidationError} When the email is empty, or `tenant` has no value.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {WrapsEmailError} With `tenant`, when the installed `@aws-sdk/client-sesv2` is older than
   *   3.1057.0. Nothing is sent then: it would read the account's list instead.
   * @throws {SESError} For every other SES failure.
   *
   * @example
   * ```typescript
   * const entry = await email.suppression.get('ada@example.com', { tenant: 'crumb-and-clover' });
   * if (entry) console.log(entry.reason, entry.lastUpdated);
   * ```
   */
  async get(email: string, options?: { tenant?: string }): Promise<SuppressionEntry | null> {
    const tenant = readTenant(options);
    if (!email) {
      throw new ValidationError('Email address is required', 'email');
    }

    try {
      const response = await this.client.send(
        forTenant(
          new GetSuppressedDestinationCommand({ EmailAddress: email, ...tenantName(tenant) }),
          tenant
        )
      );

      const dest = response.SuppressedDestination;
      if (!dest?.EmailAddress || !dest.LastUpdateTime) {
        return null;
      }
      return {
        email: dest.EmailAddress,
        reason: dest.Reason as SuppressionReason,
        lastUpdated: dest.LastUpdateTime,
        messageId: dest.Attributes?.MessageId,
        feedbackId: dest.Attributes?.FeedbackId,
      };
    } catch (error) {
      const tenantError = toTenantError(error, tenant);
      if (tenantError) throw tenantError;
      if ((error as { name?: string }).name === 'NotFoundException') {
        return null;
      }
      throw await this.handleError(error);
    }
  }

  /**
   * Add an email to the suppression list: the account's, or one tenant's own.
   * Idempotent — succeeds silently if already suppressed.
   *
   * @param email - The address to stop sending to.
   * @param reason - `'BOUNCE'` or `'COMPLAINT'`.
   * @param options.tenant - Change this tenant's list instead of the account's.
   * @returns Nothing.
   * @throws {ValidationError} When the email is empty or the reason is unknown, or `tenant` has no value.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {WrapsEmailError} With `tenant`, when the installed `@aws-sdk/client-sesv2` is older than
   *   3.1057.0. Nothing is sent then: it would change the account's list instead.
   * @throws {SESError} For every other SES failure.
   *
   * @example
   * ```typescript
   * await email.suppression.add('ada@example.com', 'COMPLAINT', { tenant: 'crumb-and-clover' });
   * ```
   */
  async add(
    email: string,
    reason: SuppressionReason,
    options?: { tenant?: string }
  ): Promise<void> {
    const tenant = readTenant(options);
    if (!email) {
      throw new ValidationError('Email address is required', 'email');
    }
    if (reason !== 'BOUNCE' && reason !== 'COMPLAINT') {
      throw new ValidationError('Reason must be BOUNCE or COMPLAINT', 'reason');
    }

    try {
      await this.client.send(
        forTenant(
          new PutSuppressedDestinationCommand({
            EmailAddress: email,
            Reason: reason,
            ...tenantName(tenant),
          }),
          tenant
        )
      );
    } catch (error) {
      throw toTenantError(error, tenant) ?? (await this.handleError(error));
    }
  }

  /**
   * Remove an email from the suppression list: the account's, or one tenant's own.
   * Idempotent — silently succeeds if email is not on the list.
   *
   * @param email - The address to allow again.
   * @param options.tenant - Change this tenant's list instead of the account's.
   * @returns Nothing.
   * @throws {ValidationError} When the email is empty, or `tenant` has no value.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {WrapsEmailError} With `tenant`, when the installed `@aws-sdk/client-sesv2` is older than
   *   3.1057.0. Nothing is sent then: it would change the account's list instead.
   * @throws {SESError} For every other SES failure.
   *
   * @example
   * ```typescript
   * await email.suppression.remove('ada@example.com', { tenant: 'crumb-and-clover' });
   * ```
   */
  async remove(email: string, options?: { tenant?: string }): Promise<void> {
    const tenant = readTenant(options);
    if (!email) {
      throw new ValidationError('Email address is required', 'email');
    }

    try {
      await this.client.send(
        forTenant(
          new DeleteSuppressedDestinationCommand({ EmailAddress: email, ...tenantName(tenant) }),
          tenant
        )
      );
    } catch (error) {
      const tenantError = toTenantError(error, tenant);
      if (tenantError) throw tenantError;
      if ((error as { name?: string }).name === 'NotFoundException') {
        return;
      }
      throw await this.handleError(error);
    }
  }

  /**
   * List suppressed emails with optional filters, on the account's list or one tenant's own.
   *
   * @param options - Filters, paging, and `tenant` to read that tenant's list.
   * @returns One page of entries, and `nextToken` when there are more.
   * @throws {ValidationError} When `tenant` has no value.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {WrapsEmailError} With `tenant`, when the installed `@aws-sdk/client-sesv2` is older than
   *   3.1057.0. Nothing is sent then: it would read the account's list instead.
   * @throws {SESError} For every other SES failure.
   *
   * @example
   * ```typescript
   * const { entries, nextToken } = await email.suppression.list({
   *   tenant: 'crumb-and-clover',
   *   reason: 'COMPLAINT',
   * });
   * ```
   */
  async list(options: SuppressionListOptions = {}): Promise<SuppressionListResult> {
    const tenant = readTenant(options);
    try {
      const response = await this.client.send(
        forTenant(
          new ListSuppressedDestinationsCommand({
            Reasons: options.reason ? [options.reason] : undefined,
            StartDate: options.startDate,
            EndDate: options.endDate,
            PageSize: options.maxResults || 100,
            NextToken: options.continuationToken,
            ...tenantName(tenant),
          }),
          tenant
        )
      );

      const entries: SuppressionEntry[] = [];
      for (const s of response.SuppressedDestinationSummaries || []) {
        if (!s.EmailAddress || !s.LastUpdateTime) {
          continue;
        }
        entries.push({
          email: s.EmailAddress,
          reason: s.Reason as SuppressionReason,
          lastUpdated: s.LastUpdateTime,
        });
      }

      return {
        entries,
        nextToken: response.NextToken,
      };
    } catch (error) {
      throw toTenantError(error, tenant) ?? (await this.handleError(error));
    }
  }

  /**
   * Route through the shared mapper so a credential-chain failure here becomes
   * a `CredentialsError` rather than escaping as raw AWS text, exactly as it
   * does on the send path.
   */
  private async handleError(error: unknown): Promise<Error> {
    return mapAwsSdkError(error, 'SES request failed', { region: await this.errorRegion(error) });
  }

  /**
   * The region to name in an error, resolved only when the message will use it.
   * Resolution can walk to IMDS, so every other failure skips it.
   */
  private async errorRegion(error: unknown): Promise<string | undefined> {
    if (!isUnverifiedIdentityError(error)) {
      return undefined;
    }
    try {
      return await this.client.config.region();
    } catch {
      return undefined;
    }
  }
}
