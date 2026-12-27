export interface MlflowErrorOptions {
  status?: number;
  errorCode?: string;
  endpoint?: string;
  responseBody?: unknown;
}

export class MlflowError extends Error {
  readonly status: number | undefined;
  readonly errorCode: string | undefined;
  readonly endpoint: string | undefined;
  readonly responseBody: unknown;

  constructor(message: string, options: MlflowErrorOptions = {}) {
    super(message);
    this.name = "MlflowError";
    this.status = options.status;
    this.errorCode = options.errorCode;
    this.endpoint = options.endpoint;
    this.responseBody = options.responseBody;
  }
}

/** Match MlflowError and optionally narrow its errorCode. */
export function isMlflowError<
  Value extends MlflowError['errorCode'],
>(
  error: unknown, code: Value, ...others: Value[]
): error is MlflowError & { readonly errorCode: Value };
export function isMlflowError(
  error: unknown, ...codes: MlflowError['errorCode'][]
): error is MlflowError;
export function isMlflowError(
  error: unknown, ...codes: MlflowError['errorCode'][]
): error is MlflowError {
  return error instanceof MlflowError &&
    (codes.length === 0 || codes.includes(error.errorCode));
}
