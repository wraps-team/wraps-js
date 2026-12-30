import { describe, expect, it } from 'vitest';
import { SESError, WrapsEmailError } from './errors';
import {
  classifyTenantFailure,
  TenantNotFoundError,
  TenantNotReadyError,
  TenantPausedError,
  toTenantError,
} from './tenant-errors';

const ACCOUNT = '123456789012';
const TENANT_ARN = `arn:aws:ses:us-east-1:${ACCOUNT}:tenant/crumb-and-clover/tn-0example`;
const PAUSED = `Sending disabled for <${TENANT_ARN}>. For more information, please check the resource configuration and status.`;
const NOT_READY = `Tenant not associated with resources [arn:aws:ses:us-east-1:${ACCOUNT}:identity/apps.example.com, arn:aws:ses:us-east-1:${ACCOUNT}:configuration-set/my-set].`;
const NOT_FOUND = `Tenant crumb-and-clover for AwsAccountId ${ACCOUNT} not found.`;
const NOT_FOUND_LIST = 'The requested tenant <crumb-and-clover> does not exist.';

function awsError(name: string, message: string) {
  return Object.assign(new Error(message), { name, $metadata: { requestId: 'req-1' } });
}

describe('classifyTenantFailure', () => {
  it.each([
    ['MessageRejected', PAUSED, 'tenant_paused'],
    ['AccessDeniedException', NOT_READY, 'tenant_not_ready'],
    ['NotFoundException', NOT_FOUND, 'tenant_not_found'],
    ['NotFoundException', NOT_FOUND_LIST, 'tenant_not_found'],
    // A sender in front of SES may write its own text after Amazon's start.
    ['MessageRejected', 'Sending disabled for this app', 'tenant_paused'],
  ])('%s: %s', (name, message, code) => {
    expect(classifyTenantFailure(name, message)).toBe(code);
  });

  it.each([
    [
      'a paused configuration set',
      'MessageRejected',
      `Sending disabled for <arn:aws:ses:us-east-1:${ACCOUNT}:configuration-set/my-set>.`,
    ],
    [
      'a paused identity',
      'MessageRejected',
      `Sending disabled for <arn:aws:ses:us-east-1:${ACCOUNT}:identity/example.com>.`,
    ],
    ['an unverified address', 'MessageRejected', 'Email address is not verified.'],
    ['an IAM refusal', 'AccessDeniedException', 'User is not authorized to perform: ses:SendEmail'],
    [
      'a missing configuration set',
      'NotFoundException',
      'Configuration set my-set does not exist.',
    ],
    [
      'a missing configuration set named in brackets',
      'NotFoundException',
      'The requested configuration set <x> does not exist.',
    ],
    [
      'an address that is not on a tenant list',
      'NotFoundException',
      'Email address a@example.com does not exist on your tenant suppression list.',
    ],
    ['the right text under another name', 'BadRequestException', PAUSED],
  ])('leaves %s alone', (_label, name, message) => {
    expect(classifyTenantFailure(name, message)).toBeNull();
  });
});

describe('toTenantError', () => {
  it.each([
    ['MessageRejected', PAUSED, TenantPausedError, 'TenantPausedError'],
    ['AccessDeniedException', NOT_READY, TenantNotReadyError, 'TenantNotReadyError'],
    ['NotFoundException', NOT_FOUND, TenantNotFoundError, 'TenantNotFoundError'],
    ['NotFoundException', NOT_FOUND_LIST, TenantNotFoundError, 'TenantNotFoundError'],
  ])('turns %s into its own error', (name, message, ErrorClass, className) => {
    const cause = awsError(name, message);
    const error = toTenantError(cause, 'crumb-and-clover');

    expect(error).toBeInstanceOf(ErrorClass);
    expect(error).toBeInstanceOf(SESError);
    expect(error).toBeInstanceOf(WrapsEmailError);
    expect(error).toMatchObject({
      name: className,
      code: name,
      requestId: 'req-1',
      retryable: false,
      tenant: 'crumb-and-clover',
    });
    expect(error?.cause).toBe(cause);
  });

  it.each([
    ['MessageRejected', PAUSED],
    ['AccessDeniedException', NOT_READY],
    ['NotFoundException', NOT_FOUND],
    ['NotFoundException', NOT_FOUND_LIST],
  ])('keeps the account number and ARNs of a %s out of the message', (name, message) => {
    for (const tenant of ['crumb-and-clover', undefined]) {
      const error = toTenantError(awsError(name, message), tenant);
      expect(error?.message).toBeTruthy();
      expect(error?.message).not.toMatch(/\d{12}|arn:/);
    }
  });

  it('never reads the tenant from the text', () => {
    const error = toTenantError(awsError('MessageRejected', PAUSED));
    expect(error?.tenant).toBeUndefined();
    expect(error?.message).not.toContain('crumb-and-clover');
  });

  it.each([[awsError('TooManyRequestsException', 'Slow down')], [undefined], ['text'], [{}]])(
    'returns null for anything else',
    (error) => {
      expect(toTenantError(error, 'crumb-and-clover')).toBeNull();
    }
  );
});
