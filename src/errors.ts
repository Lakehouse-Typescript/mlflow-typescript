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
