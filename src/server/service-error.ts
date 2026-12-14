export class MlflowServiceError extends Error {
  constructor(
    readonly errorCode: string,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "MlflowServiceError";
  }
}

export function missingResource(resource: string, identifier: string): MlflowServiceError {
  return new MlflowServiceError("RESOURCE_DOES_NOT_EXIST", 404, `${resource} '${identifier}' does not exist.`);
}

export function invalidParameter(message: string): MlflowServiceError {
  return new MlflowServiceError("INVALID_PARAMETER_VALUE", 400, message);
}
