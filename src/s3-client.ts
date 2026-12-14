import { S3Client } from "@aws-sdk/client-s3";

export interface MlflowS3ClientOptions {
  region?: string;
  endpoint?: string;
  forcePathStyle?: boolean;
}

export function createMlflowS3Client(options: MlflowS3ClientOptions = {}): S3Client {
  const endpoint = options.endpoint ?? process.env.MLFLOW_S3_ENDPOINT_URL ?? process.env.AWS_ENDPOINT_URL_S3;
  const configuredPathStyle = process.env.MLFLOW_S3_FORCE_PATH_STYLE;
  let forcePathStyle = options.forcePathStyle ?? (endpoint !== undefined);
  if (options.forcePathStyle === undefined && configuredPathStyle !== undefined) {
    if (configuredPathStyle !== "true" && configuredPathStyle !== "false") {
      throw new TypeError("MLFLOW_S3_FORCE_PATH_STYLE must be 'true' or 'false'.");
    }
    forcePathStyle = configuredPathStyle === "true";
  }

  return new S3Client({
    region: options.region ?? process.env.MLFLOW_S3_REGION ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? "us-east-1",
    ...(endpoint === undefined ? {} : { endpoint }),
    forcePathStyle,
  });
}
