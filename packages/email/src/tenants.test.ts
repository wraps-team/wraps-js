import { SESv2Client } from '@aws-sdk/client-sesv2';
import * as old from 'client-sesv2-3-1056';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESError, ValidationError, WrapsEmailError } from './errors';
import { TenantNotFoundError, TenantPausedError } from './tenant-errors';
import { WrapsEmailTenants } from './tenants';

const NAME = 'crumb-and-clover';
const REGION = 'eu-west-1';
const ACCOUNT = '123456789012';
const ARN = `arn:aws:ses:${REGION}:${ACCOUNT}`;
const MANUAL = 'Status manually updated.';
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' };

interface StoredTenant {
  id: string;
  tags: Array<{ Key: string; Value: string }>;
  suppression?: { SuppressionScope: string; SuppressedReasons: string[] };
  policy: string;
  customer?: { Status: string; Cause: string };
  amazon?: { Status: string; Cause: string };
  resources: string[];
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    message: string
  ) {
    super(message);
  }
}

/** SES as far as tenants go, with state, behind the AWS SDK's network layer. */
class FakeSes {
  identities = new Map<string, { ConfigurationSetName?: string }>();
  configurationSets = new Set<string>();
  tenants = new Map<string, StoredTenant>();
  calls: Array<{ name: string; input: any }> = [];
  failNext = new Map<string, Refusal>();
  pageSize = 100;
  hideSendingStatus = false;

  arnOf(name: string) {
    return `${ARN}:tenant/${name}/${this.tenants.get(name)?.id}`;
  }

  names() {
    return this.calls.map((call) => call.name);
  }

  callsTo(name: string) {
    return this.calls.filter((call) => call.name === name).map((call) => call.input);
  }

  readonly requestHandler = {
    handle: async (request: any) => {
      const { body } = request;
      const text = body && typeof body !== 'string' ? new TextDecoder().decode(body) : body;
      const reply = (statusCode: number, value: object, type?: string) => ({
        response: {
          statusCode,
          headers: {
            'content-type': 'application/json',
            'x-amzn-requestid': 'req-1',
            ...(type ? { 'x-amzn-errortype': type } : {}),
          },
          body: new Blob([JSON.stringify(value)]).stream(),
        },
      });
      try {
        return reply(200, this.route(request.method, request.path, text ? JSON.parse(text) : {}));
      } catch (error) {
        if (error instanceof Refusal) {
          return reply(error.status, { message: error.message }, error.type);
        }
        throw error;
      }
    },
  } as any;

  private route(method: string, path: string, input: any): object {
    const parts = path.replace('/v2/email/', '').split('/').map(decodeURIComponent);
    const [first, second, third] = parts;
    const act = (name: string, run: () => object, logged = input) => {
      this.calls.push({ name, input: logged });
      const failure = this.failNext.get(name);
      if (failure) {
        this.failNext.delete(name);
        throw failure;
      }
      return run();
    };

    if (first === 'identities') return act('GetEmailIdentity', () => this.identity(second), second);
    if (first === 'configuration-sets') {
      return act('GetConfigurationSet', () => this.configurationSet(second), second);
    }
    if (first === 'tags') return act('TagResource', () => this.tag(input));
    if (first === 'reputation') {
      const [arn, action] = [parts[3], parts[4]];
      if (method === 'GET') return act('GetReputationEntity', () => this.reputation(arn), arn);
      if (action === 'policy') return act('UpdatePolicy', () => this.setPolicy(arn, input));
      return act('UpdateStatus', () => this.setStatus(arn, input));
    }
    if (second === undefined) return act('CreateTenant', () => this.create(input));
    if (second === 'get') return act('GetTenant', () => ({ Tenant: this.describe(input) }));
    if (second === 'list') return act('ListTenants', () => this.list(input));
    if (second === 'delete') {
      return act('DeleteTenant', () => {
        this.find(input.TenantName);
        this.tenants.delete(input.TenantName);
        return {};
      });
    }
    if (third === 'list') return act('ListTenantResources', () => this.resources(input));
    return act('Associate', () => this.associate(input));
  }

  private find(name: string): StoredTenant {
    const tenant = this.tenants.get(name);
    if (!tenant) {
      throw new Refusal(
        404,
        'NotFoundException',
        `Tenant ${name} for AwsAccountId ${ACCOUNT} not found.`
      );
    }
    return tenant;
  }

  private byArn(arn: string): StoredTenant {
    return this.find(arn.split('/')[1]);
  }

  private identity(name: string) {
    const identity = this.identities.get(name);
    if (!identity) {
      throw new Refusal(404, 'NotFoundException', `Email identity ${name} does not exist.`);
    }
    return identity;
  }

  private configurationSet(name: string) {
    if (!this.configurationSets.has(name)) {
      throw new Refusal(404, 'NotFoundException', `Configuration set <${name}> does not exist.`);
    }
    return { ConfigurationSetName: name };
  }

  private create(input: any) {
    const suppression = input.SuppressionAttributes;
    if (suppression && !(suppression.SuppressionScope && suppression.SuppressedReasons)) {
      throw new Refusal(400, 'BadRequestException', 'Scope and reasons must be sent together');
    }
    if (this.tenants.has(input.TenantName)) {
      throw new Refusal(400, 'AlreadyExistsException', 'Tenant already exists');
    }
    this.tenants.set(input.TenantName, {
      id: `tn-${this.tenants.size}example`,
      tags: input.Tags ?? [],
      suppression,
      policy: `arn:aws:ses:${REGION}:aws:reputation-policy/standard`,
      resources: [],
    });
    return this.describe(input);
  }

  private describe({ TenantName }: { TenantName: string }) {
    const tenant = this.find(TenantName);
    return {
      TenantName,
      TenantId: tenant.id,
      TenantArn: this.arnOf(TenantName),
      CreatedTimestamp: 1_798_000_000,
      Tags: tenant.tags,
      SuppressionAttributes: tenant.suppression,
      ...(this.hideSendingStatus ? {} : { SendingStatus: this.sendingStatus(tenant) }),
    };
  }

  private sendingStatus(tenant: StoredTenant) {
    if (tenant.amazon?.Status === 'DISABLED') return 'DISABLED';
    return tenant.customer?.Status ?? 'ENABLED';
  }

  private list({ Filter, PageSize = this.pageSize, NextToken = '0' }: any) {
    const names = [...this.tenants.keys()].filter(
      (name) => !Filter || this.sendingStatus(this.find(name)) === Filter.SENDING_STATUS
    );
    const from = Number(NextToken);
    return {
      Tenants: names.slice(from, from + PageSize).map((TenantName) => {
        const { Tags: _tags, ...info } = this.describe({ TenantName });
        return info;
      }),
      NextToken: from + PageSize < names.length ? String(from + PageSize) : undefined,
    };
  }

  private reputation(arn: string) {
    const tenant = this.byArn(arn);
    return {
      ReputationEntity: {
        ReputationEntityReference: arn,
        ReputationEntityType: 'RESOURCE',
        ReputationManagementPolicy: tenant.policy,
        CustomerManagedStatus: tenant.customer,
        AwsSesManagedStatus: tenant.amazon,
        SendingStatusAggregate: this.sendingStatus(tenant),
        ReputationImpact: 'NONE',
      },
    };
  }

  private setPolicy(arn: string, { ReputationEntityPolicy }: any) {
    if (
      !/^arn:aws:ses:eu-west-1:aws:reputation-policy\/(standard|strict|none)$/.test(
        ReputationEntityPolicy
      )
    ) {
      throw new Refusal(400, 'BadRequestException', 'Provided resource identifier is invalid');
    }
    this.byArn(arn).policy = ReputationEntityPolicy;
    return {};
  }

  private setStatus(arn: string, { SendingStatus }: any) {
    this.byArn(arn).customer = { Status: SendingStatus, Cause: MANUAL };
    return {};
  }

  private tag({ ResourceArn, Tags }: any) {
    this.byArn(ResourceArn).tags.push(...Tags);
    return {};
  }

  private resources({ TenantName, NextToken = '0' }: any) {
    const { resources } = this.find(TenantName);
    const from = Number(NextToken);
    return {
      TenantResources: resources.slice(from, from + this.pageSize).map((ResourceArn) => ({
        ResourceArn,
        ResourceType: ResourceArn.includes(':identity/') ? 'EMAIL_IDENTITY' : 'CONFIGURATION_SET',
      })),
      NextToken: from + this.pageSize < resources.length ? String(from + this.pageSize) : undefined,
    };
  }

  private associate({ TenantName, ResourceArn }: any) {
    const { resources } = this.find(TenantName);
    if (resources.includes(ResourceArn)) {
      throw new Refusal(400, 'AlreadyExistsException', 'Association already exists');
    }
    resources.push(ResourceArn);
    return {};
  }
}

let ses: FakeSes;
let tenants: WrapsEmailTenants;

const createClient = (Client: typeof SESv2Client) =>
  new Client({
    region: REGION,
    credentials,
    maxAttempts: 1,
    requestHandler: ses.requestHandler,
  });

beforeEach(() => {
  ses = new FakeSes();
  ses.identities.set('apps.example.com', { ConfigurationSetName: 'default-set' });
  ses.identities.set('plain.example.com', {});
  ses.configurationSets.add('default-set').add('my-set');
  tenants = new WrapsEmailTenants(createClient(SESv2Client));
});

const options = { name: NAME, identities: ['apps.example.com'] };
const denied = () => new Refusal(403, 'AccessDeniedException', 'User is not authorized');
const WRITES = ['CreateTenant', 'TagResource', 'UpdatePolicy', 'Associate', 'DeleteTenant'];
const writes = () => ses.names().filter((name) => WRITES.includes(name));

describe('create()', () => {
  it('makes a tenant that can send, and returns it', async () => {
    const result = await tenants.create({ ...options, configurationSets: ['my-set'] });

    expect(result).toEqual({
      created: true,
      tenant: {
        name: NAME,
        id: 'tn-0example',
        arn: `${ARN}:tenant/${NAME}/tn-0example`,
        createdAt: new Date(1_798_000_000_000),
        status: 'active',
        pausedBy: null,
        pauseReason: null,
        pausePolicy: 'standard',
        suppression: 'tenant',
        identities: ['apps.example.com'],
        configurationSets: ['default-set', 'my-set'],
        managedByWraps: true,
      },
    });
    expect(ses.tenants.get(NAME)?.resources).toEqual([
      `${ARN}:identity/apps.example.com`,
      `${ARN}:configuration-set/default-set`,
      `${ARN}:configuration-set/my-set`,
    ]);
    expect(ses.tenants.get(NAME)?.tags).toEqual([{ Key: 'ManagedBy', Value: 'wraps' }]);
    // A new tenant starts on Amazon's standard policy.
    expect(ses.names()).not.toContain('UpdatePolicy');
  });

  it('associates no configuration set when there is none', async () => {
    const { tenant } = await tenants.create({ name: NAME, identities: ['plain.example.com'] });
    expect(tenant.configurationSets).toEqual([]);
  });

  it.each([
    ['a missing name', { name: undefined }, 'name'],
    ['a name SES refuses', { name: 'crumb.clover' }, 'name'],
    ['no identities', { identities: undefined }, 'identities'],
    ['an empty identities list', { identities: [] }, 'identities'],
    ['a blank identity', { identities: [''] }, 'identities'],
    ['identities that are not a list', { identities: 'apps.example.com' }, 'identities'],
    ['a blank configuration set', { configurationSets: [''] }, 'configurationSets'],
    ['an unknown pausePolicy', { pausePolicy: 'lenient' }, 'pausePolicy'],
    ['an unknown suppression', { suppression: 'global' }, 'suppression'],
  ])('refuses %s before any request', async (_label, change, field) => {
    const error = await tenants.create({ ...options, ...change } as any).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field });
    expect(ses.calls).toHaveLength(0);
  });

  it.each([
    ['identity', { identities: ['apps.example.com', 'typo.example.com'] }, 'identities', 'typo'],
    ['configuration set', { configurationSets: ['typo-set'] }, 'configurationSets', 'typo-set'],
  ])('creates nothing when an %s does not exist', async (_label, change, field, named) => {
    const error = await tenants.create({ ...options, ...change }).catch((e) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field });
    expect(error.message).toContain(named);
    expect(writes()).toEqual([]);
  });

  it("creates nothing when an identity's default configuration set is gone", async () => {
    ses.configurationSets.delete('default-set');
    const error = await tenants.create(options).catch((e) => e);

    expect(error).toMatchObject({ name: 'ValidationError', field: 'configurationSets' });
    expect(error.message).toContain('default-set');
    expect(writes()).toEqual([]);
  });

  it('creates nothing when a lookup fails for another reason', async () => {
    ses.failNext.set('GetEmailIdentity', denied());
    const error = await tenants.create(options).catch((e) => e);

    expect(error).toBeInstanceOf(SESError);
    expect(error).toMatchObject({ code: 'AccessDeniedException' });
    expect(writes()).toEqual([]);
  });

  it('leaves the suppression setting out for suppression: "account"', async () => {
    const { tenant } = await tenants.create({ ...options, suppression: 'account' });

    expect(ses.callsTo('CreateTenant')[0]).not.toHaveProperty('SuppressionAttributes');
    expect(tenant.suppression).toBeNull();
  });

  it.each(['strict', 'none'] as const)('applies pausePolicy: "%s"', async (pausePolicy) => {
    const { tenant } = await tenants.create({ ...options, pausePolicy });
    expect(tenant.pausePolicy).toBe(pausePolicy);
  });

  it('builds ARNs in the partition of the tenant', async () => {
    const create = (ses as any).describe.bind(ses);
    (ses as any).describe = (input: any) => {
      const tenant = create(input);
      return { ...tenant, TenantArn: tenant.TenantArn.replace('arn:aws:', 'arn:aws-us-gov:') };
    };
    await tenants.create(options);

    expect(ses.callsTo('Associate').map((input) => input.ResourceArn)).toEqual([
      `arn:aws-us-gov:ses:${REGION}:${ACCOUNT}:identity/apps.example.com`,
      `arn:aws-us-gov:ses:${REGION}:${ACCOUNT}:configuration-set/default-set`,
    ]);
  });

  describe('on a tenant that exists', () => {
    it('adds what is missing and changes nothing else', async () => {
      await tenants.create({ ...options, pausePolicy: 'strict', suppression: 'account' });
      const { tenant, created } = await tenants.create({
        ...options,
        configurationSets: ['my-set'],
      });

      expect(created).toBe(false);
      expect(tenant).toMatchObject({
        configurationSets: ['default-set', 'my-set'],
        pausePolicy: 'strict',
        suppression: null,
      });
    });

    it('applies a pausePolicy that is passed, also "standard"', async () => {
      await tenants.create({ ...options, pausePolicy: 'strict' });
      const { tenant } = await tenants.create({ ...options, pausePolicy: 'standard' });
      expect(tenant.pausePolicy).toBe('standard');
    });

    it.each(['strict', 'none'] as const)(
      'finishes the job after the policy step failed (%s)',
      async (pausePolicy) => {
        ses.failNext.set('UpdatePolicy', denied());
        const first = await tenants.create({ ...options, pausePolicy }).catch((e) => e);

        expect(first).toBeInstanceOf(WrapsEmailError);
        expect(first.message).toContain(NAME);
        expect(first.message).toContain(pausePolicy);
        expect(first.message).toContain('Call create() again');
        expect(first.cause).toMatchObject({ name: 'AccessDeniedException' });

        const second = await tenants.create({ ...options, pausePolicy });
        expect(second.created).toBe(false);
        expect(second.tenant).toMatchObject({ pausePolicy, identities: ['apps.example.com'] });
      }
    );

    it('finishes the job after an association failed, and deletes nothing', async () => {
      ses.failNext.set('Associate', denied());
      const first = await tenants.create(options).catch((e) => e);

      expect(first).toBeInstanceOf(WrapsEmailError);
      expect(first.message).toContain('apps.example.com');
      expect(first.message).toContain('Call create() again');
      expect(first.cause).toMatchObject({ name: 'AccessDeniedException' });
      expect(ses.names()).not.toContain('DeleteTenant');
      expect(ses.tenants.has(NAME)).toBe(true);

      const second = await tenants.create(options);
      expect(second.created).toBe(false);
      expect(second.tenant).toMatchObject({
        identities: ['apps.example.com'],
        configurationSets: ['default-set'],
      });
    });

    const existing = (tags: StoredTenant['tags']) =>
      ses.tenants.set(NAME, {
        id: 'tn-other',
        tags,
        policy: `arn:aws:ses:${REGION}:aws:reputation-policy/none`,
        resources: [],
      });

    it('refuses a tenant Wraps did not make, and explains adopt', async () => {
      existing([]);
      const error = await tenants.create(options).catch((e) => e);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ field: 'name' });
      expect(error.message).toContain('adopt: true');
      expect(ses.tenants.get(NAME)).toMatchObject({ tags: [], resources: [] });
    });

    it('takes it over with adopt: true', async () => {
      existing([{ Key: 'team', Value: 'bakery' }]);
      const { tenant, created } = await tenants.create({ ...options, adopt: true });

      expect(created).toBe(false);
      expect(tenant).toMatchObject({
        managedByWraps: true,
        pausePolicy: 'none',
        identities: ['apps.example.com'],
      });
      expect(ses.tenants.get(NAME)?.tags).toEqual([
        { Key: 'team', Value: 'bakery' },
        { Key: 'ManagedBy', Value: 'wraps' },
      ]);
    });

    it('refuses a tenant of another tool, also with adopt: true', async () => {
      existing([{ Key: 'ManagedBy', Value: 'terraform' }]);

      for (const adopt of [undefined, true]) {
        const error = await tenants.create({ ...options, adopt }).catch((e) => e);
        expect(error).toMatchObject({ name: 'ValidationError', field: 'name' });
        expect(error.message).toContain('terraform');
      }
      expect(ses.tenants.get(NAME)).toMatchObject({
        tags: [{ Key: 'ManagedBy', Value: 'terraform' }],
        resources: [],
      });
    });
  });
});

describe('an @aws-sdk/client-sesv2 too old for these fields (3.1056.0)', () => {
  let oldTenants: WrapsEmailTenants;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('@aws-sdk/client-sesv2', () => old);
    const { WrapsEmailTenants: OldTenants } = await import('./tenants');
    oldTenants = new OldTenants(createClient(old.SESv2Client as unknown as typeof SESv2Client));
  });

  afterEach(() => {
    vi.doUnmock('@aws-sdk/client-sesv2');
    vi.resetModules();
  });

  it('create() creates nothing', async () => {
    const error = await oldTenants.create(options).catch((e) => e);
    expect(error.message).toContain('@aws-sdk/client-sesv2 3.1057.0 or later');
    expect(writes()).toEqual([]);
  });

  it('create() works with suppression: "account"', async () => {
    const { tenant } = await oldTenants.create({ ...options, suppression: 'account' });
    expect(tenant).toMatchObject({ name: NAME, suppression: null });
  });

  it('list() refuses the filter instead of returning every tenant', async () => {
    const error = await oldTenants.list({ status: 'paused' }).catch((e) => e);
    expect(error.message).toContain('a newer @aws-sdk/client-sesv2');
    expect(ses.calls).toHaveLength(0);
  });
});

describe('get()', () => {
  it('returns null when there is no such tenant', async () => {
    expect(await tenants.get(NAME)).toBeNull();
  });

  it('throws on any other failure', async () => {
    ses.failNext.set('GetTenant', denied());
    await expect(tenants.get(NAME)).rejects.toMatchObject({
      name: 'SESError',
      code: 'AccessDeniedException',
    });
  });

  it('reads every page of resources', async () => {
    await tenants.create({ ...options, configurationSets: ['my-set'] });
    ses.pageSize = 2;
    const tenant = await tenants.get(NAME);

    expect(ses.callsTo('ListTenantResources').slice(-2)).toHaveLength(2);
    expect(tenant?.identities).toEqual(['apps.example.com']);
    expect(tenant?.configurationSets).toEqual(['default-set', 'my-set']);
  });

  const finding = 'High bounce rate finding.';
  it.each([
    ['nobody', undefined, undefined, 'active', null, null],
    ['you', { Status: 'DISABLED', Cause: MANUAL }, undefined, 'paused', 'you', MANUAL],
    ['policy', { Status: 'DISABLED', Cause: finding }, undefined, 'paused', 'policy', finding],
    [
      'amazon',
      { Status: 'REINSTATED', Cause: MANUAL },
      { Status: 'DISABLED', Cause: 'Under review.' },
      'paused',
      'amazon',
      'Under review.',
    ],
    [
      'amazon, over a manual pause',
      { Status: 'DISABLED', Cause: MANUAL },
      { Status: 'DISABLED', Cause: 'Under review.' },
      'paused',
      'amazon',
      'Under review.',
    ],
    [
      'nobody, after a resume',
      { Status: 'ENABLED', Cause: MANUAL },
      undefined,
      'active',
      null,
      null,
    ],
  ])('paused by %s', async (_label, customer, amazon, status, pausedBy, pauseReason) => {
    await tenants.create(options);
    Object.assign(ses.tenants.get(NAME) as StoredTenant, { customer, amazon });

    expect(await tenants.get(NAME)).toMatchObject({ status, pausedBy, pauseReason });
  });

  it('reports an unknown policy and an account-wide list for what they are', async () => {
    await tenants.create(options);
    Object.assign(ses.tenants.get(NAME) as StoredTenant, {
      policy: `arn:aws:ses:${REGION}:${ACCOUNT}:reputation-policy/own`,
      suppression: { SuppressionScope: 'ACCOUNT', SuppressedReasons: ['BOUNCE'] },
    });

    expect(await tenants.get(NAME)).toMatchObject({ pausePolicy: null, suppression: 'account' });
  });
});

describe('list()', () => {
  beforeEach(async () => {
    for (const name of ['a', 'b', 'c']) await tenants.create({ ...options, name });
    await tenants.pause('b');
  });

  it('returns one page at a time', async () => {
    const first = await tenants.list({ maxResults: 2 });
    const second = await tenants.list({ maxResults: 2, nextToken: first.nextToken });

    expect(first.tenants).toEqual([
      {
        name: 'a',
        id: 'tn-0example',
        arn: `${ARN}:tenant/a/tn-0example`,
        createdAt: new Date(1_798_000_000_000),
        status: 'active',
      },
      expect.objectContaining({ name: 'b', status: 'paused' }),
    ]);
    expect(first.nextToken).toBeTruthy();
    expect(second.tenants.map((t) => t.name)).toEqual(['c']);
    expect(second.nextToken).toBeUndefined();
  });

  it('filters on paused', async () => {
    const { tenants: paused } = await tenants.list({ status: 'paused' });
    expect(paused.map((t) => t.name)).toEqual(['b']);
  });

  it('refuses any other status', async () => {
    const before = ses.calls.length;
    await expect(tenants.list({ status: 'active' as 'paused' })).rejects.toMatchObject({
      name: 'ValidationError',
      field: 'status',
    });
    expect(ses.calls).toHaveLength(before);
  });

  it('says so when Amazon returned no status', async () => {
    ses.hideSendingStatus = true;
    const { tenants: page } = await tenants.list();
    expect(page.map((t) => t.status)).toEqual([null, null, null]);
  });
});

describe('pause() and resume()', () => {
  it('stop and restart one tenant', async () => {
    await tenants.create(options);
    await tenants.pause(NAME);
    expect(await tenants.get(NAME)).toMatchObject({ status: 'paused', pausedBy: 'you' });

    await tenants.resume(NAME);
    expect(await tenants.get(NAME)).toMatchObject({ status: 'active', pausedBy: null });
    // ENABLED would let the policy pause it again over the same findings.
    expect(ses.callsTo('UpdateStatus').map((input) => input.SendingStatus)).toEqual([
      'DISABLED',
      'REINSTATED',
    ]);
  });

  it('resume() throws when Amazon keeps the tenant paused', async () => {
    await tenants.create(options);
    await tenants.pause(NAME);
    (ses.tenants.get(NAME) as StoredTenant).amazon = { Status: 'DISABLED', Cause: 'Review.' };
    const error = await tenants.resume(NAME).catch((e) => e);

    expect(error).toBeInstanceOf(TenantPausedError);
    expect(error).toMatchObject({ tenant: NAME, retryable: false, requestId: 'req-1' });
    expect(error.message).toMatch(/Amazon paused/);
    expect(error.message).toMatch(/AWS support case/);
    // Our own pause is cleared all the same: it sends again as soon as Amazon lets it.
    expect(ses.tenants.get(NAME)?.customer?.Status).toBe('REINSTATED');
  });

  it.each(['pause', 'resume'] as const)('%s() throws without such a tenant', async (method) => {
    const error = await tenants[method](NAME).catch((e) => e);

    expect(error).toBeInstanceOf(TenantNotFoundError);
    expect(error).toMatchObject({ tenant: NAME, code: 'NotFoundException' });
    expect(error.message).not.toMatch(/\d{12}|arn:/);
  });
});

describe('delete()', () => {
  it('deletes a tenant Wraps made, and only that', async () => {
    await tenants.create(options);
    await tenants.delete(NAME);

    expect(ses.tenants.has(NAME)).toBe(false);
    expect(ses.identities.has('apps.example.com')).toBe(true);
    expect(ses.configurationSets.has('default-set')).toBe(true);
  });

  it('resolves when there is none', async () => {
    await expect(tenants.delete(NAME)).resolves.toBeUndefined();
    expect(ses.names()).not.toContain('DeleteTenant');
  });

  it.each([[[]], [[{ Key: 'ManagedBy', Value: 'terraform' }]]])(
    'refuses a tenant with the tags %j',
    async (tags) => {
      await tenants.create(options);
      (ses.tenants.get(NAME) as StoredTenant).tags = tags;
      const error = await tenants.delete(NAME).catch((e) => e);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ field: 'name' });
      expect(ses.tenants.has(NAME)).toBe(true);
    }
  );
});

describe('names', () => {
  it.each(['get', 'pause', 'resume', 'delete'] as const)(
    '%s() checks the name before any request',
    async (method) => {
      await expect(tenants[method]('crumb.clover')).rejects.toMatchObject({
        name: 'ValidationError',
        field: 'name',
      });
      expect(ses.calls).toHaveLength(0);
    }
  );
});
