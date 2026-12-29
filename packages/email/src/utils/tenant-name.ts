import { ValidationError } from '../errors';

const TENANT_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** SES tenant names: 1 to 64 letters, digits, "-" and "_". */
export function validateTenantName(name: unknown, field = 'tenant'): asserts name is string {
  if (typeof name !== 'string' || !TENANT_NAME.test(name)) {
    throw new ValidationError(
      `Invalid tenant name in field: ${field}. Use 1 to 64 letters, digits, "-" and "_", got: ${JSON.stringify(name)}`,
      field
    );
  }
}

/** Read an optional `tenant`. A key that is present must hold a name. */
export function readTenant(options: { tenant?: string } | undefined): string | undefined {
  if (options === undefined) return undefined;
  if (typeof options !== 'object' || options === null) {
    // A bare name would otherwise be dropped, and the call would run outside every tenant.
    throw new ValidationError('Pass the tenant as an object: { tenant: "name" }', 'tenant');
  }
  if (!('tenant' in options)) return undefined;

  const { tenant } = options;
  if (tenant === undefined || tenant === null || tenant === '') {
    throw new ValidationError(
      '`tenant` was passed without a value. Leave it out to send without a tenant.',
      'tenant'
    );
  }
  validateTenantName(tenant);
  return tenant;
}

/** For methods without tenant support: throw when a `tenant` key is present. */
export function refuseTenant(options: object, field: string, message: string): void {
  if ('tenant' in options) {
    throw new ValidationError(message, field);
  }
}
