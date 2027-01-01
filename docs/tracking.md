# MLflow tracking and artifact storage

[Project overview](../README.md) · [Quick start](../README.md#quick-start) · [CLI](../README.md#command-line) · [Features](../FEATURES.md) · [Guide](guide.md)

[Log a training run](#log-a-training-run) · [Optional integrations](#optional-integrations) · [List a bounded directory](#list-a-bounded-directory)

## Log a training run

For a training loop, send a group of samples with
`await client.logBatch(runId, { metrics })`. The client validates the
entries up front, then splits large requests by entry count and UTF-8
size. Chunks run in order. If a batch stops partway through, check which
steps reached the server before retrying.

## Optional integrations

Install the drivers for the features you use alongside `mlflow-typescript`. For a global CLI installation, add `--global` to the matching command.

```sh
npm install @azure/identity @azure/storage-blob  # Azure artifacts
npm install @google-cloud/storage               # Google Cloud Storage
npm install mysql2                             # MySQL
npm install mssql                              # SQL Server
npm install sharp                              # Image logging
```

## List a bounded directory

Pass `signal: AbortSignal.timeout(5000)` alongside `maxItems` to bound the wait
for a page. Cancellation stops the iterator and forwards the signal to the store.
S3 and Azure cancel the underlying request. Stores that ignore the signal
may finish their current request after the caller returns.


`iterateArtifacts(store, rootKey, "models", { maxResults: 50, maxItems: 120 })`
returns an async iterator. Import it from `mlflow-typescript` and loop with
`for await`. The final request asks for at most 20 entries after two full
pages. Breaking the loop stops further requests. A repeated continuation
token raises `MlflowError` and a zero total skips the first request.

## Resource cleanup

Use `await using` with `MlflowTrackingServer` and `MlflowModelServer` to call `close()`
on scope exit.

Keep each server in scope for the lifetime of its listener. Model server cleanup also
closes the Python runtime when configured.

## Narrow caught errors

Import `isMlflowError` from `mlflow-typescript` or `mlflow-typescript/errors`.
`isMlflowError(error, 'RESOURCE_DOES_NOT_EXIST')` narrows `error.errorCode` to
`'RESOURCE_DOES_NOT_EXIST'`. Pass `error` alone to match the class. Pass several values to match any one of them.

## Development

```sh
npm install
npm test
npm run typecheck
```

### Size a logging batch

Measure encoded UTF-8 bytes alongside the entry count. The logging tests
check chunk order, validate all entries before sending and stop at the first
failed chunk.

```sh
npm run build
node --test test/batch-logging.test.mjs
```
