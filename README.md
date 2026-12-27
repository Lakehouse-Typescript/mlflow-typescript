# MLflow TypeScript — Experiment tracking and model registry

Track machine learning experiments, manage models, and inspect traces with an MLflow server and TypeScript client. Log runs from Node.js, store metadata and artifacts, and compare results in the browser UI.

Node.js 22.15.0+ · [`mlflow-typescript` on npm][lh-pkg] · [Ecosystem][lh-hub]

[Quick start](#quick-start) · [Client only](#client-only) · [Features](https://github.com/Lakehouse-Typescript/mlflow-typescript/blob/main/FEATURES.md) · [Guides](docs/index.md) · [Development](#development) · [License](LICENSE)

## Quick start

The installed command is `mlflow`. Its aliases are `mlflow-ts` and `mlflow-typescript`.

Use Node.js 22.15 or newer. Choose the directory where you want the local database and artifacts, then install the CLI and start the server.

```sh
npm install --global mlflow-typescript
mlflow server
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000) to view experiments,
runs, traces, and models. By default, metadata is stored in `./mlflow.db` and
artifacts in `./mlflow-artifacts`. From a second terminal, run
`curl --fail http://127.0.0.1:5000/health` and look for `OK` before
sending a training run.

To run alongside a service such as Marquez that also uses port `5000`, start
MLflow with `mlflow server --port 5050`. Use `http://127.0.0.1:5050` for the
UI, health check and client `trackingUri` in the examples below.

To run from a checkout, use `npm install`, `npm run build`, and `npm start`.
The [user guide](docs/guide.md) covers database setup, artifact stores,
projects, client tracking, model serving, tracing, and evaluation workflows.

## Client only

Keep the tracking server running. In a second terminal, run `npm install mlflow-typescript`
in the project containing your script. Save the example as `info.mjs` and run
`node info.mjs` to print the server information. The `/client` entry point loads
independently of the HTTP server and artifact stores.

```ts
import { MlflowClient } from "mlflow-typescript/client";

const client = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
console.log(await client.getServerInfo());
```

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

## Documentation

See the [documentation index](docs/index.md) for links by task.

## Resource cleanup

Use `await using` with `MlflowTrackingServer` and `MlflowModelServer` to call `close()`
on scope exit.

Keep each server in scope for the lifetime of its listener. Model server cleanup also
closes the Python runtime when configured.

## Narrow caught errors

Import `isMlflowError` from `mlflow-typescript` or `mlflow-typescript/errors`.
`isMlflowError(error, 'RESOURCE_DOES_NOT_EXIST')` narrows `error.errorCode` to
`'RESOURCE_DOES_NOT_EXIST'`. Pass several values to match any of them, or just
`error` to match the class.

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

## License

Apache-2.0. See [LICENSE](LICENSE).

[lh-pkg]: https://www.npmjs.com/package/mlflow-typescript
[lh-hub]: https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs
