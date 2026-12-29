export { SESError, ValidationError, WrapsEmailError } from './errors';
export { TenantNotFoundError, TenantNotReadyError, TenantPausedError } from './tenant-errors';
export type { EmailAddress, SendEmailResult } from './types';
export { htmlToPlainText } from './utils/html-to-text';
export type { WorkerSendEmailParams, WrapsEmailWorkerConfig } from './workers-client';
export { WrapsEmail } from './workers-client';
