import { describe, expect, it } from 'vitest';
import { ValidationError } from '../errors';
import { readTenant, refuseTenant, validateTenantName } from './tenant-name';

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('validateTenantName', () => {
  it.each(['a', 'crumb-and-clover', 'App_42', 'x'.repeat(64)])('accepts %s', (name) => {
    expect(thrownBy(() => validateTenantName(name))).toBeUndefined();
  });

  it.each([
    ['65 characters', 'x'.repeat(65)],
    ['a dot', 'crumb.clover'],
    ['a space', 'crumb clover'],
    ['a slash', 'crumb/clover'],
    ['a trailing newline', 'crumb\n'],
    ['a non-ASCII letter', 'café'],
    ['a number', 42],
    ['nothing', undefined],
  ])('refuses %s, naming the field', (_label, name) => {
    const error = thrownBy(() => validateTenantName(name, 'name'));
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ field: 'name' });
  });
});

describe('readTenant', () => {
  it('returns undefined when there is no tenant key', () => {
    expect(readTenant(undefined)).toBeUndefined();
    expect(readTenant({})).toBeUndefined();
  });

  it('returns the name exactly as given', () => {
    expect(readTenant({ tenant: 'Crumb-And_Clover' })).toBe('Crumb-And_Clover');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty string', ''],
  ])('refuses a tenant key that holds %s', (_label, tenant) => {
    const error = thrownBy(() => readTenant({ tenant } as { tenant?: string }));
    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({
      field: 'tenant',
      message: '`tenant` was passed without a value. Leave it out to send without a tenant.',
    });
  });

  it('refuses a name SES would refuse', () => {
    expect(thrownBy(() => readTenant({ tenant: 'crumb.clover' }))).toMatchObject({
      name: 'ValidationError',
      field: 'tenant',
    });
  });

  it('refuses a bare name in place of the options object', () => {
    expect(thrownBy(() => readTenant('crumb' as unknown as { tenant?: string }))).toMatchObject({
      name: 'ValidationError',
      field: 'tenant',
    });
  });
});

describe('refuseTenant', () => {
  it('does nothing without a tenant key', () => {
    expect(thrownBy(() => refuseTenant({ to: 'a@example.com' }, 'tenant', 'No.'))).toBeUndefined();
  });

  it.each([
    ['a name', 'crumb'],
    ['undefined', undefined],
  ])('throws the given message and field when the key holds %s', (_label, tenant) => {
    expect(thrownBy(() => refuseTenant({ tenant }, 'entries[1].tenant', 'No.'))).toMatchObject({
      name: 'ValidationError',
      field: 'entries[1].tenant',
      message: 'No.',
    });
  });
});
