import { MlflowServiceError } from '../error-definitions.js';
export { MlflowServiceError } from '../error-definitions.js';

export function missingResource(resource: string, identifier: string): MlflowServiceError {
  return new MlflowServiceError("RESOURCE_DOES_NOT_EXIST", 404, `${resource} '${identifier}' does not exist.`);
}

export function invalidParameter(message: string): MlflowServiceError {
  return new MlflowServiceError("INVALID_PARAMETER_VALUE", 400, message);
}
