export class MalformedTraceArchiveError extends Error {}

export class MalformedTraceArtifactError extends Error {}

export class MlflowProjectCancelledError extends Error {
  constructor(
    readonly runId?: string,
    cause?: unknown,
  ) {
    super('Project execution was cancelled.', { cause });
    this.name = 'MlflowProjectCancelledError';
  }
}

export class MlflowServiceError extends Error {
  constructor(
    readonly errorCode: string,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'MlflowServiceError';
  }
}

export class UnsupportedTraceArchiveError extends Error {}
