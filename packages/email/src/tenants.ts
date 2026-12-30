import type { SESv2Client, TenantInfo as SesTenantInfo } from '@aws-sdk/client-sesv2';
import {
  CreateTenantCommand,
  CreateTenantResourceAssociationCommand,
  DeleteTenantCommand,
  GetConfigurationSetCommand,
  GetEmailIdentityCommand,
  GetReputationEntityCommand,
  GetTenantCommand,
  ListTenantResourcesCommand,
  ListTenantsCommand,
  TagResourceCommand,
  UpdateReputationEntityCustomerManagedStatusCommand,
  UpdateReputationEntityPolicyCommand,
} from '@aws-sdk/client-sesv2';
import { mapAwsSdkError, ValidationError, WrapsEmailError } from './errors';
import { TenantNotFoundError, TenantPausedError } from './tenant-errors';
import type {
  CreateTenantOptions,
  CreateTenantResult,
  Tenant,
  TenantListOptions,
  TenantListResult,
  TenantPausePolicy,
  TenantSummary,
} from './types';
import { validateTenantName } from './utils/tenant-name';
import { guardRequest, NEEDS_3_1057, NEEDS_NEWER } from './utils/wire-guard';

const PAUSE_POLICIES: readonly TenantPausePolicy[] = ['standard', 'strict', 'none'];
const MANAGED_BY = { Key: 'ManagedBy', Value: 'wraps' };
/** What Amazon records as the cause of a pause or resume through its API or console. */
const MANUAL_CAUSE = 'Status manually updated.';

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name;

export class WrapsEmailTenants {
  constructor(private client: SESv2Client) {}

  /**
   * Create a tenant and let it send from the given domains.
   *
   * Everything is looked up first, so a typo creates nothing. Calling it again for the same tenant is
   * safe: it adds what is missing. It never deletes anything, also when a step fails halfway.
   *
   * @param options - The tenant's name, its sending identities, and its settings. See
   *   {@link CreateTenantOptions}.
   * @returns The tenant, and `created: false` when it existed already.
   * @throws {ValidationError} When an option is invalid, an identity or configuration set doesn't
   *   exist, or the name belongs to a tenant Wraps didn't make. `error.field` names the option.
   * @throws {WrapsEmailError} When a step after the creation failed: the message names it, `cause`
   *   holds the AWS error, and calling `create()` again finishes the job. Also when the installed
   *   `@aws-sdk/client-sesv2` is older than 3.1057.0 and `suppression` isn't `'account'`; nothing is
   *   created then.
   * @throws {SESError} For every other SES failure.
   *
   * @example
   * ```typescript
   * const { tenant, created } = await email.tenants.create({
   *   name: 'crumb-and-clover',
   *   identities: ['apps.example.com'],
   * });
   * ```
   */
  async create(options: CreateTenantOptions): Promise<CreateTenantResult> {
    validateCreateOptions(options);
    const { name, pausePolicy } = options;
    const { identities, configurationSets } = await this.lookUpResources(options);

    const { arn, created } = await this.createOrFind(options);
    const [, partition, , region, account] = arn.split(':');

    // A new tenant starts on Amazon's standard policy.
    if (pausePolicy && !(created && pausePolicy === 'standard')) {
      await finishing(name, `setting its pause policy to "${pausePolicy}"`, () =>
        this.client.send(
          new UpdateReputationEntityPolicyCommand({
            ReputationEntityType: 'RESOURCE',
            ReputationEntityReference: arn,
            ReputationEntityPolicy: `arn:${partition}:ses:${region}:aws:reputation-policy/${pausePolicy}`,
          })
        )
      );
    }

    const resources = [
      ...identities.map((identity) => ({
        label: `identity "${identity}"`,
        path: `identity/${identity}`,
      })),
      ...configurationSets.map((set) => ({
        label: `configuration set "${set}"`,
        path: `configuration-set/${set}`,
      })),
    ];
    for (const { label, path } of resources) {
      await finishing(name, `associating ${label}`, async () => {
        try {
          await this.client.send(
            new CreateTenantResourceAssociationCommand({
              TenantName: name,
              ResourceArn: `arn:${partition}:ses:${region}:${account}:${path}`,
            })
          );
        } catch (error) {
          if (errorName(error) !== 'AlreadyExistsException') throw error;
        }
      });
    }

    const tenant = await this.get(name);
    if (!tenant) {
      throw new WrapsEmailError(`Tenant "${name}" was deleted while create() was running.`);
    }
    return { tenant, created };
  }

  /**
   * Get one tenant, with its status, who paused it, and what it may send with.
   *
   * @param name - The tenant's name.
   * @returns The tenant, or `null` when there is none. Its `suppression` is `null` when Amazon didn't
   *   report the setting: the tenant then uses the account's list, or the installed
   *   `@aws-sdk/client-sesv2` is too old to report it.
   * @throws {ValidationError} When the name isn't a valid tenant name.
   * @throws {SESError} When SES refuses one of the lookups.
   *
   * @example
   * ```typescript
   * const tenant = await email.tenants.get('crumb-and-clover');
   * if (tenant?.status === 'paused') console.log(tenant.pausedBy, tenant.pauseReason);
   * ```
   */
  async get(name: string): Promise<Tenant | null> {
    validateTenantName(name, 'name');
    const found = await this.find(name);
    if (!found) return null;

    const [{ entity }, resources] = await Promise.all([
      this.reputation(found.summary.arn),
      this.resourceNames(name),
    ]);

    return {
      ...found.summary,
      ...readPause(entity),
      pausePolicy: readPausePolicy(entity.ReputationManagementPolicy),
      suppression: readSuppression(found.tenant.SuppressionAttributes?.SuppressionScope),
      ...resources,
      managedByWraps: found.managedBy === MANAGED_BY.Value,
    };
  }

  /**
   * List tenants, one page at a time. Use {@link WrapsEmailTenants.get} for who paused a tenant and
   * what it may send with.
   *
   * @param options - `status: 'paused'` to see only paused tenants, plus paging.
   * @returns One page of tenants, and `nextToken` when there are more.
   * @throws {ValidationError} When `status` is anything but `'paused'`.
   * @throws {WrapsEmailError} With `status`, when the installed `@aws-sdk/client-sesv2` is too old to
   *   send the filter. Nothing is sent then.
   * @throws {SESError} When SES refuses the call.
   *
   * @example
   * ```typescript
   * const { tenants, nextToken } = await email.tenants.list({ status: 'paused' });
   * ```
   */
  async list(options: TenantListOptions = {}): Promise<TenantListResult> {
    const { status, maxResults, nextToken } = options;
    if (status !== undefined && status !== 'paused') {
      throw new ValidationError(
        `Invalid status: ${JSON.stringify(status)}. Only "paused" can be filtered on.`,
        'status'
      );
    }

    const command = new ListTenantsCommand({
      ...(status ? { Filter: { SENDING_STATUS: 'DISABLED' } } : {}),
      PageSize: maxResults,
      NextToken: nextToken,
    });
    if (status) {
      guardRequest(command, (sent) => sent.Filter !== undefined, NEEDS_NEWER);
    }

    try {
      const response = await this.client.send(command);
      return {
        tenants: (response.Tenants ?? []).map((tenant) => ({
          ...readSummary(tenant),
          status: tenant.SendingStatus ? readStatus(tenant.SendingStatus) : null,
        })),
        nextToken: response.NextToken,
      };
    } catch (error) {
      throw mapAwsSdkError(error);
    }
  }

  /**
   * Stop one tenant from sending. Other tenants keep sending.
   *
   * @param name - The tenant's name.
   * @returns Nothing.
   * @throws {ValidationError} When the name isn't a valid tenant name.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {SESError} When SES refuses the call.
   *
   * @example
   * ```typescript
   * await email.tenants.pause('crumb-and-clover');
   * ```
   */
  async pause(name: string): Promise<void> {
    validateTenantName(name, 'name');
    const { summary } = await this.describe(name);
    await this.setSendingStatus(summary.arn, 'DISABLED');
  }

  /**
   * Let a paused tenant send again, also when its pause policy still has open findings.
   *
   * @param name - The tenant's name.
   * @returns Nothing.
   * @throws {ValidationError} When the name isn't a valid tenant name.
   * @throws {TenantNotFoundError} When there is no such tenant.
   * @throws {TenantPausedError} When Amazon itself paused the tenant and keeps it paused. Answer the
   *   AWS support case about it. Your own pause is cleared all the same, so the tenant sends again as
   *   soon as Amazon lets it. Call `pause()` again if you don't want that. The message is meant for
   *   you, not for your customer, and `code` is `'Unknown'`: Amazon refused no request.
   * @throws {SESError} When SES refuses the call.
   *
   * @example
   * ```typescript
   * await email.tenants.resume('crumb-and-clover');
   * ```
   */
  async resume(name: string): Promise<void> {
    validateTenantName(name, 'name');
    const { summary } = await this.describe(name);
    // ENABLED would let the policy pause it again at once over the same findings.
    await this.setSendingStatus(summary.arn, 'REINSTATED');

    const { entity, requestId } = await this.reputation(summary.arn);
    if (entity.AwsSesManagedStatus?.Status === 'DISABLED') {
      throw new TenantPausedError(
        `Amazon paused tenant "${name}", and only Amazon can resume it. Answer the AWS support case about it.`,
        // No request was refused, so there is no Amazon error name to give.
        { code: 'Unknown', requestId, tenant: name }
      );
    }
  }

  /**
   * Delete a tenant that Wraps made, with its suppression list. Its domains and configuration sets
   * stay. A deleted name can be made again with a clean record.
   *
   * @param name - The tenant's name.
   * @returns Nothing, also when there is no such tenant.
   * @throws {ValidationError} When the name isn't a valid tenant name, or the tenant doesn't have the
   *   tag `ManagedBy: wraps`.
   * @throws {SESError} When SES refuses the call.
   *
   * @example
   * ```typescript
   * await email.tenants.delete('crumb-and-clover');
   * ```
   */
  async delete(name: string): Promise<void> {
    validateTenantName(name, 'name');
    const found = await this.find(name);
    if (!found) return;
    if (found.managedBy !== MANAGED_BY.Value) {
      throw new ValidationError(
        `Tenant "${name}" does not have the tag ManagedBy: wraps, so Wraps will not delete it.`,
        'name'
      );
    }

    try {
      await this.client.send(new DeleteTenantCommand({ TenantName: name }));
    } catch (error) {
      if (errorName(error) === 'NotFoundException') return;
      throw mapAwsSdkError(error);
    }
  }

  /** Check that every identity and configuration set exists, and add each identity's default set. */
  private async lookUpResources(options: CreateTenantOptions) {
    const identities = [...new Set(options.identities)];
    /** Each set, with the identity that brought it in when the caller didn't pass it. */
    const sets = new Map<string, string | undefined>();

    for (const identity of identities) {
      const { ConfigurationSetName } = await this.lookUp(
        () => this.client.send(new GetEmailIdentityCommand({ EmailIdentity: identity })),
        `Identity "${identity}" does not exist in this AWS account and region. Nothing was created.`,
        'identities'
      );
      if (ConfigurationSetName) sets.set(ConfigurationSetName, identity);
    }
    for (const set of options.configurationSets ?? []) {
      sets.set(set, undefined);
    }
    for (const [set, identity] of sets) {
      await this.lookUp(
        () => this.client.send(new GetConfigurationSetCommand({ ConfigurationSetName: set })),
        `Configuration set "${set}"${identity ? `, the default of identity "${identity}",` : ''} does not exist in this AWS account and region. Nothing was created.`,
        'configurationSets'
      );
    }
    return { identities, configurationSets: [...sets.keys()] };
  }

  private async lookUp<T>(call: () => Promise<T>, missing: string, field: string): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (errorName(error) === 'NotFoundException') {
        throw new ValidationError(missing, field);
      }
      throw mapAwsSdkError(error);
    }
  }

  private async createOrFind(
    options: CreateTenantOptions
  ): Promise<{ arn: string; created: boolean }> {
    const { name, suppression = 'tenant', adopt } = options;
    const command = new CreateTenantCommand({
      TenantName: name,
      Tags: [MANAGED_BY],
      // The account's list is Amazon's default, and a scope without reasons is refused.
      ...(suppression === 'tenant'
        ? {
            SuppressionAttributes: {
              SuppressionScope: 'TENANT',
              SuppressedReasons: ['BOUNCE', 'COMPLAINT'],
            },
          }
        : {}),
    });
    if (suppression === 'tenant') {
      guardRequest(command, (sent) => sent.SuppressionAttributes !== undefined, NEEDS_3_1057);
    }

    try {
      const response = await this.client.send(command);
      return { arn: readSummary(response).arn, created: true };
    } catch (error) {
      if (errorName(error) !== 'AlreadyExistsException') throw mapAwsSdkError(error);
    }

    const { summary, managedBy } = await this.describe(name);
    if (managedBy !== MANAGED_BY.Value) {
      if (managedBy !== undefined) {
        throw new ValidationError(
          `Tenant "${name}" exists and belongs to another tool: its tag ManagedBy is "${managedBy}". Pick another name.`,
          'name'
        );
      }
      if (adopt !== true) {
        throw new ValidationError(
          `Tenant "${name}" exists, and Wraps did not make it. Pass \`adopt: true\` to take it over: that adds the tag ManagedBy: wraps and lets delete() remove it.`,
          'name'
        );
      }
      try {
        await this.client.send(
          new TagResourceCommand({ ResourceArn: summary.arn, Tags: [MANAGED_BY] })
        );
      } catch (error) {
        throw mapAwsSdkError(error);
      }
    }
    return { arn: summary.arn, created: false };
  }

  private async describe(name: string) {
    try {
      const { Tenant: tenant } = await this.client.send(new GetTenantCommand({ TenantName: name }));
      if (!tenant) throw new WrapsEmailError('Invalid response from SES: missing Tenant');
      return {
        tenant,
        summary: readSummary(tenant),
        managedBy: tenant.Tags?.find((tag) => tag.Key === MANAGED_BY.Key)?.Value,
      };
    } catch (error) {
      if (errorName(error) === 'NotFoundException') {
        const { $metadata } = error as { $metadata?: { requestId?: string } };
        throw new TenantNotFoundError(`Tenant "${name}" was not found.`, {
          code: 'NotFoundException',
          requestId: $metadata?.requestId ?? 'unknown',
          tenant: name,
          cause: error,
        });
      }
      throw mapAwsSdkError(error);
    }
  }

  private async find(name: string) {
    try {
      return await this.describe(name);
    } catch (error) {
      if (error instanceof TenantNotFoundError) return null;
      throw error;
    }
  }

  private async reputation(arn: string) {
    try {
      const { ReputationEntity, $metadata } = await this.client.send(
        new GetReputationEntityCommand({
          ReputationEntityType: 'RESOURCE',
          ReputationEntityReference: arn,
        })
      );
      if (!ReputationEntity?.SendingStatusAggregate) {
        throw new WrapsEmailError('Invalid response from SES: missing SendingStatusAggregate');
      }
      return { entity: ReputationEntity, requestId: $metadata.requestId ?? 'unknown' };
    } catch (error) {
      throw mapAwsSdkError(error);
    }
  }

  private async setSendingStatus(arn: string, status: 'DISABLED' | 'REINSTATED'): Promise<void> {
    try {
      await this.client.send(
        new UpdateReputationEntityCustomerManagedStatusCommand({
          ReputationEntityType: 'RESOURCE',
          ReputationEntityReference: arn,
          SendingStatus: status,
        })
      );
    } catch (error) {
      throw mapAwsSdkError(error);
    }
  }

  private async resourceNames(name: string) {
    const identities: string[] = [];
    const configurationSets: string[] = [];
    let nextToken: string | undefined;
    try {
      do {
        const page = await this.client.send(
          new ListTenantResourcesCommand({ TenantName: name, NextToken: nextToken })
        );
        for (const { ResourceArn } of page.TenantResources ?? []) {
          // arn:<partition>:ses:<region>:<account>:<type>/<name>
          const [, type, resource] = ResourceArn?.match(/^(?:[^:]*:){5}([^/]+)\/(.+)$/) ?? [];
          if (type === 'identity') identities.push(resource);
          if (type === 'configuration-set') configurationSets.push(resource);
        }
        nextToken = page.NextToken;
      } while (nextToken);
    } catch (error) {
      throw mapAwsSdkError(error);
    }
    return { identities, configurationSets };
  }
}

function validateCreateOptions(options: CreateTenantOptions): void {
  validateTenantName(options?.name, 'name');
  const { identities, configurationSets, pausePolicy, suppression } = options;

  const isNameList = (value: unknown) =>
    Array.isArray(value) && value.every((item) => typeof item === 'string' && item !== '');
  if (!isNameList(identities) || identities.length === 0) {
    throw new ValidationError(
      'Pass at least one verified domain or address in `identities`',
      'identities'
    );
  }
  if (configurationSets !== undefined && !isNameList(configurationSets)) {
    throw new ValidationError(
      '`configurationSets` must be a list of configuration set names',
      'configurationSets'
    );
  }
  if (pausePolicy !== undefined && !PAUSE_POLICIES.includes(pausePolicy)) {
    throw new ValidationError(
      `Invalid pausePolicy: ${JSON.stringify(pausePolicy)}. Use "standard", "strict" or "none".`,
      'pausePolicy'
    );
  }
  if (suppression !== undefined && suppression !== 'tenant' && suppression !== 'account') {
    throw new ValidationError(
      `Invalid suppression: ${JSON.stringify(suppression)}. Use "tenant" or "account".`,
      'suppression'
    );
  }
}

/** Run a step that comes after the tenant exists, and say how to go on when it fails. */
async function finishing(name: string, step: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (cause) {
    const reason = errorName(cause) ?? 'unknown error';
    throw Object.assign(
      new WrapsEmailError(
        `Tenant "${name}" exists, but ${step} failed (${reason}). Call create() again with the same options to finish the job.`
      ),
      { cause }
    );
  }
}

function readSummary(tenant: SesTenantInfo): Omit<TenantSummary, 'status'> {
  const { TenantName, TenantId, TenantArn, CreatedTimestamp } = tenant;
  if (!TenantName || !TenantId || !TenantArn || !CreatedTimestamp) {
    throw new WrapsEmailError('Invalid response from SES: missing tenant data');
  }
  return { name: TenantName, id: TenantId, arn: TenantArn, createdAt: CreatedTimestamp };
}

function readStatus(sendingStatus: string | undefined): 'active' | 'paused' {
  return sendingStatus === 'DISABLED' ? 'paused' : 'active';
}

interface StatusRecord {
  Status?: string;
  Cause?: string;
}

/** Who paused the tenant. A policy pause and a manual one share a record, told apart by its cause. */
function readPause(entity: {
  SendingStatusAggregate?: string;
  CustomerManagedStatus?: StatusRecord;
  AwsSesManagedStatus?: StatusRecord;
}): Pick<Tenant, 'status' | 'pausedBy' | 'pauseReason'> {
  const status = readStatus(entity.SendingStatusAggregate);
  if (status === 'active') return { status, pausedBy: null, pauseReason: null };

  const { AwsSesManagedStatus: amazon, CustomerManagedStatus: customer } = entity;
  if (amazon?.Status === 'DISABLED') {
    return { status, pausedBy: 'amazon', pauseReason: amazon.Cause ?? null };
  }
  return {
    status,
    pausedBy: customer?.Cause === MANUAL_CAUSE ? 'you' : 'policy',
    pauseReason: customer?.Cause ?? null,
  };
}

function readPausePolicy(arn: string | undefined): TenantPausePolicy | null {
  const name = arn?.split('/').pop();
  return PAUSE_POLICIES.find((policy) => policy === name) ?? null;
}

function readSuppression(scope: string | undefined): Tenant['suppression'] {
  if (scope === 'TENANT') return 'tenant';
  if (scope === 'ACCOUNT') return 'account';
  return null;
}
