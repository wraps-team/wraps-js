import { WrapsEmailError } from '../errors';

const NOTHING_SENT =
  'and an older version is installed. Nothing was sent to AWS. Update it, for example:\npnpm up @aws-sdk/client-sesv2';

/** For the fields that 3.1057.0 added. */
export const NEEDS_3_1057 = `This call needs @aws-sdk/client-sesv2 3.1057.0 or later, ${NOTHING_SENT}`;

/** For fields where the first version that sends them isn't known. */
export const NEEDS_NEWER = `This call needs a newer @aws-sdk/client-sesv2, ${NOTHING_SENT}`;

type SentFields = Record<string, unknown>;

/** The part of an AWS SDK command this guard touches. */
interface GuardableCommand {
  middlewareStack: {
    add(
      // biome-ignore lint/suspicious/noExplicitAny: the stack is typed per command, and this works on any
      middleware: (next: any) => (args: any) => Promise<any>,
      options: { step: 'build'; name: string }
    ): void;
  };
}

function readRequest(request: unknown): SentFields | null {
  const { query, body } = (request ?? {}) as { query?: SentFields; body?: unknown };
  if (query?.TenantName !== undefined) {
    return { TenantName: query.TenantName };
  }
  try {
    // A string or bytes, depending on the AWS SDK version.
    const text = typeof body === 'string' ? body : new TextDecoder().decode(body as Uint8Array);
    return JSON.parse(text) as SentFields;
  } catch {
    return null;
  }
}

/** True when the request names this tenant. */
export function hasTenantName(tenant: string): (sent: SentFields) => boolean {
  return (sent) => sent.TenantName === tenant;
}

/**
 * Stop a command, unsent, when the request the AWS SDK built lacks a field the command was given.
 *
 * An AWS SDK older than a field drops it without an error. Removing an address from a tenant's
 * suppression list would then go out as removing it from the whole account's list. This checks the
 * finished request, before it is signed.
 *
 * @param command - The command to guard. It is changed in place and returned.
 * @param isPresent - Whether the fields that go out hold what this call depends on.
 * @param message - The error message when they don't: {@link NEEDS_3_1057} or {@link NEEDS_NEWER}.
 */
export function guardRequest<T extends GuardableCommand>(
  command: T,
  isPresent: (sent: SentFields) => boolean,
  message: string
): T {
  command.middlewareStack.add(
    (next) => async (args) => {
      const sent = readRequest(args.request);
      if (!sent || !isPresent(sent)) {
        throw new WrapsEmailError(message);
      }
      return next(args);
    },
    { step: 'build', name: 'wrapsWireGuard' }
  );
  return command;
}
