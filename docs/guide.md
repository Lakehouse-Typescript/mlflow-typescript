# MLflow TypeScript

[Project overview](../README.md) · [Quick start](../README.md#quick-start) · [CLI](../README.md#command-line) · [Features](../FEATURES.md)

A standalone TypeScript implementation of MLflow with a REST server, SQLite, PostgreSQL, MySQL, or SQL Server metadata storage, local artifacts, a browser UI, and a Node.js client SDK for experiment tracking, model management, GenAI workflows, and AI Gateway requests.

[Quick start](#start-the-tracking-platform) · [Development](#development) · [License](#license)

<details>
<summary>Contents</summary>

- [Start the tracking platform](#start-the-tracking-platform)
- [Upgrade the tracking database](#upgrade-the-tracking-database)
- [Migrate a FileStore](#migrate-a-filestore)
- [Run MLflow Projects](#run-mlflow-projects)
- [Manage experiments and runs](#manage-experiments-and-runs)
- [Manage traces](#manage-traces)
- [Manage run artifacts](#manage-run-artifacts)
- [Clean up deleted tracking data](#clean-up-deleted-tracking-data)
- [Store artifacts in S3](#store-artifacts-in-s3)
- [Store artifacts in Google Cloud Storage](#store-artifacts-in-google-cloud-storage)
- [Store artifacts in Azure Blob Storage](#store-artifacts-in-azure-blob-storage)
- [Serve MLflow models](#serve-mlflow-models)
  - [TypeScript flavor](#typescript-flavor)
- [Protect the tracking server](#protect-the-tracking-server)
- [Use isolated workspaces](#use-isolated-workspaces)
- [Track experiments from TypeScript](#track-experiments-from-typescript)
- [Explore a local demo](#explore-a-local-demo)
  - [Generate demo data through the API](#generate-demo-data-through-the-api)
- [Log system metrics](#log-system-metrics)
- [Route model requests through AI Gateway](#route-model-requests-through-ai-gateway)
- [Capabilities](#capabilities)
- [MLflow API compatibility](#mlflow-api-compatibility)
  - [Query with GraphQL](#query-with-graphql)
- [Skills Registry](#skills-registry)
- [Batch logging](#batch-logging)
- [Search and pagination](#search-and-pagination)
- [Artifacts](#artifacts)
- [Logged models and lineage](#logged-models-and-lineage)
  - [Model signatures and input examples](#model-signatures-and-input-examples)
- [Traces](#traces)
  - [Archive older trace spans](#archive-older-trace-spans)
  - [Saved custom trace views](#saved-custom-trace-views)
- [Connect MCP clients](#connect-mcp-clients)
- [Scorer registry](#scorer-registry)
- [Online scoring](#online-scoring)
- [GenAI evaluation](#genai-evaluation)
- [Evaluation dataset registry](#evaluation-dataset-registry)
- [Trace issue triage](#trace-issue-triage)
- [Detect issues from traces](#detect-issues-from-traces)
- [Label schemas](#label-schemas)
- [Trace review queues](#trace-review-queues)
- [Prompt registry](#prompt-registry)
- [Optimize prompts](#optimize-prompts)
- [MCP server registry](#mcp-server-registry)
- [Manual tracing](#manual-tracing)
- [OpenAI tracing](#openai-tracing)
- [Anthropic tracing](#anthropic-tracing)
- [Model registry](#model-registry)
- [Webhooks](#webhooks)
- [Client authentication and options](#client-authentication-and-options)
- [Error handling](#error-handling)
- [Development](#development)
- [API references](#api-references)
- [License](#license)

</details>


## Start the tracking platform

Requirements: Node.js 22.15 or later.

Load environment settings from a dotenv file before any command. Values already present in the shell take precedence:

```sh
mlflow --env-file .env server
mlflow --env-file=.env mcp run
```

```sh
npm install
npm run build
npm start
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000) to browse experiments, runs, metrics, parameters, tags, traces, logged models, and registered models. The default server stores metadata in `./mlflow.db` and artifacts in `./mlflow-artifacts`.

Use PostgreSQL for shared metadata storage by setting `MLFLOW_BACKEND_STORE_URI`:

```sh
MLFLOW_BACKEND_STORE_URI='postgresql://mlflow:password@localhost:5432/mlflow' npm start
```

The PostgreSQL database must exist before startup. The server creates its metadata schema when it starts; filesystem storage remains the default for artifacts, with S3-compatible, Google Cloud Storage, and Azure Blob Storage backends available through `MLFLOW_ARTIFACTS_DESTINATION`. Webhook secrets and AI Gateway provider credentials use a shared encryption key. PostgreSQL uses `./mlflow-webhook-key` by default; keep that file with the database backups, or set `MLFLOW_WEBHOOK_SECRET_KEY_PATH` to a persistent key file.

Use MySQL 8.0.13 or later for shared metadata storage with the same setting:

```sh
MLFLOW_BACKEND_STORE_URI='mysql://mlflow:password@localhost:3306/mlflow' npm start
```

Create the MySQL database before startup. The server creates its metadata tables, and named workspace databases are created when their workspace is initialized. Webhook secrets and AI Gateway provider credentials use `./mlflow-webhook-key` by default with MySQL; keep that file with the database backups, or set `MLFLOW_WEBHOOK_SECRET_KEY_PATH` to a persistent key file.

Use SQL Server for shared metadata storage with the `mssql://` URI scheme:

```sh
MLFLOW_BACKEND_STORE_URI='mssql://mlflow:password@localhost:1433/mlflow?encrypt=true&trustServerCertificate=false' npm start
```

Create the SQL Server database before startup. The server creates its metadata tables, and named workspaces use separate SQL Server schemas. Webhook secrets and AI Gateway provider credentials use `./mlflow-webhook-key` by default with SQL Server; keep that file with the database backups, or set `MLFLOW_WEBHOOK_SECRET_KEY_PATH` to a persistent key file.

## Upgrade the tracking database

Apply the current tracking and AI Gateway schema before starting a new server version:

```sh
mlflow db upgrade postgresql://mlflow:password@localhost:5432/mlflow
```

The command accepts SQLite, PostgreSQL, MySQL, and SQL Server backends. If the URI is omitted, it uses `MLFLOW_BACKEND_STORE_URI`, `MLFLOW_SERVER_DATABASE`, or a database-valued `MLFLOW_TRACKING_URI`; otherwise it uses `./mlflow.db`. It runs the same schema initialization as server startup and leaves the HTTP listener closed and the configured artifact store unchanged.

## Migrate a FileStore

Move experiment tracking data from a FileStore into a new or empty SQLite database:

```sh
node dist/cli.js migrate-filestore \
  --source ./mlruns \
  --target sqlite:///./mlflow.db
```

The source can be the `mlruns` directory or its parent. The migration preserves experiment and run IDs, timestamps, statuses, tags, params, metric history, dataset and model lineage, traces, assessments, logged models, registered models, versions, tags, and aliases. Artifact files and trace span payloads keep their existing locations, and imported metadata retains the original artifact URIs. Trace detail requests read span payloads from those retained locations. The command reports the number of records imported by category.

On default server startup, an existing `./mlruns` store is imported into `./mlflow.db` when the SQLite backend is empty. Existing artifact locations stay in place. When the SQLite backend already contains MLflow data, the server continues with that database. An explicitly configured backend URI is used as provided.

## Run MLflow Projects

Run a project directory or Git repository with a named entry point and typed parameters. The command records the source, selected environment, parameters, and final status on the tracking server.

```yaml
# MLproject
name: sales-forecast
entry_points:
  train:
    parameters:
      learning_rate: {type: float, default: 0.01}
    command: "python train.py --learning-rate {learning_rate}"
```

```sh
mlflow run ./sales-forecast --entry-point train -P learning_rate=0.03
mlflow run https://github.com/example/forecast.git --version main --subdirectory projects/sales
mlflow run ./sales-forecast --entry-point scripts/train.py -P region=west
mlflow run ./sales-forecast --entry-point train --run-id <run-id>
```

An entry point can also be a Python or shell script path. Parameters declared in `MLproject` fill command placeholders. Additional parameters are passed to the command as `--key value` arguments and logged with the run.

Pass `--run-id` or the SDK's `runId` option to reuse an existing run. The runner uses its experiment, reopens it as `RUNNING`, and records the final status when execution ends. Explicit experiment selections must match the run, and previously logged parameters must retain their values.

Git projects support branch, tag, or commit selection. For a local repository, `--version` runs the selected revision in a temporary clone and preserves the working tree. Project environments use `conda_env`, `python_env`, or `docker_env` declarations by default. Choose `--env-manager local`, `virtualenv`, `uv`, `conda`, or `docker` to select the execution environment. Set `MLFLOW_TRACKING_URI` and `MLFLOW_EXPERIMENT_ID` to choose the tracking server and experiment, or pass `--experiment-name` to find or create an experiment by name.

Docker projects declare an image under `docker_env`. The runner uses the image by default. Pass `--build-image` to include the project files in a new image, and repeat `-A` for Docker run options. The tracking URI must be reachable from the container. On Linux, `-A network=host` can share the host network.

```yaml
name: sales-forecast
docker_env:
  image: python:3.12-slim
  environment: [REGION, [MODE, training]]
entry_points:
  main:
    command: "python train.py"
```

```sh
mlflow run ./sales-forecast --build-image -A network=host
```

Docker projects also accept volume mappings under `docker_env.volumes`. SDK callers can pass `buildImage`, `dockerArgs`, and optional `dockerAuth` credentials. Authentication uses a temporary Docker configuration for the run.

Typed path parameters download supported remote artifact URIs into local storage before the project command runs. URI parameters keep remote values and resolve relative local paths from the project directory. Pass --storage-dir or set MLFLOW_TMP_DIR to retain downloaded inputs; otherwise, temporary storage is removed after the run.

Managed virtualenv and uv environments honor the Python version declared in python_env.yaml. The explicit --python-executable option or MLFLOW_PYTHON_EXECUTABLE environment variable selects an interpreter directly. Virtualenv uses pyenv for version selection, while uv uses its managed Python support.

The CLI handles Ctrl-C and termination signals by stopping the project process tree and recording a cancelled run as `KILLED`. A terminal status already recorded by the project is preserved. SDK callers can pass an `AbortSignal` and catch `MlflowProjectCancelledError`, which includes the run ID when one was created.

```ts
import { MlflowProjectCancelledError, runMlflowProject } from "mlflow-typescript";

const controller = new AbortController();
try {
  await runMlflowProject({ projectUri: "./sales-forecast", signal: controller.signal });
} catch (error) {
  if (!(error instanceof MlflowProjectCancelledError)) throw error;
  console.log(error.runId);
}
```

## Manage experiments and runs

Use the CLI to create, search, inspect, rename, delete, and restore experiments, and to create, list, inspect, delete, and restore runs. Search commands show a table by default and support JSON output for scripts.

~~~sh
mlflow experiments create --experiment-name forecasting
mlflow experiments csv --experiment-id <experiment-id> --filename runs.csv
mlflow experiments search --view active --output json
mlflow experiments get --experiment-name forecasting
mlflow experiments rename --experiment-id <experiment-id> --new-name sales-forecasting
mlflow experiments update --experiment-id <experiment-id> --trace-archival-retention 7d
mlflow experiments update --experiment-id <experiment-id> --trace-archive-now-older-than 1d

mlflow runs create --experiment-name sales-forecasting --run-name baseline --tags model=linear
mlflow runs list --experiment-id <experiment-id> --output json
mlflow runs describe --run-id <run-id>
mlflow runs link-traces --run-id <run-id> -t <trace-id> -t <another-trace-id>
~~~

Run creation uses MLFLOW_EXPERIMENT_ID or MLFLOW_EXPERIMENT_NAME when an experiment option is omitted. Listing uses MLFLOW_EXPERIMENT_ID by default. A run can link up to 100 traces per command with repeatable -t or --trace-id options. Set MLFLOW_TRACKING_URI to select the tracking server; MLFLOW_WORKSPACE and MLFLOW_TRACKING_* configure workspace and authentication. Deleted experiments and runs can be restored until permanent cleanup.

The experiment CSV command exports run metadata plus metric, parameter, and tag columns. Pass --filename to write a file, or omit it to print CSV to stdout.

Experiment trace archival settings can be updated with a retention duration, an archive request for the next scheduler pass, or both. Use the matching clear options to inherit broader retention policy or clear a pending archive request.

## Manage traces

Search traces for an experiment, retrieve a trace, remove selected or older traces, manage trace tags, and record feedback or expectations:

~~~sh
mlflow traces search --experiment-id <experiment-id> --max-results 50 --no-include-spans
mlflow traces search --filter-string "status = 'ERROR'" --output json
mlflow traces search --extract-fields "info.trace_id,info.state,data.spans.*.name"
mlflow traces get --trace-id <trace-id>
mlflow traces get --trace-id <trace-id> --extract-fields 'info.trace_id,info.tags.`mlflow.traceName`,data.spans.*.name'
mlflow traces delete --experiment-id <experiment-id> --trace-ids <trace-id>,<another-trace-id>
mlflow traces delete --experiment-id <experiment-id> --max-timestamp-millis <unix-milliseconds> --max-traces 100
mlflow traces set-tag --trace-id <trace-id> --key environment --value production
mlflow traces delete-tag --trace-id <trace-id> --key environment
mlflow traces log-feedback --trace-id <trace-id> --name helpful --value true --rationale "Answered the question" \
  --metadata '{"reviewer":"user-1"}'
mlflow traces log-expectation --trace-id <trace-id> --name expected-answer --value '"A concise answer"'
mlflow traces get-assessment --trace-id <trace-id> --assessment-id <assessment-id>
mlflow traces update-assessment --trace-id <trace-id> --assessment-id <assessment-id> --value false \
  --rationale "Missed a key detail"
mlflow traces delete-assessment --trace-id <trace-id> --assessment-id <assessment-id>
~~~

Search and deletion use MLFLOW_EXPERIMENT_ID when --experiment-id is omitted. Search displays a summary table by default; JSON output includes the next page token for continuing a search with --page-token. Trace searches include spans by default, and --no-include-spans returns metadata for a lighter response. Use --extract-fields with comma-separated dot paths to select fields for JSON or table output. A `*` selects every array item or object field, and backticks keep dotted keys such as `mlflow.traceName` together. Trace retrieval returns every field when no selection is provided.

Assessment values accept JSON scalars, arrays, and objects. Quote JSON strings as in the expectation example; unquoted text is also accepted as a string. Feedback defaults to a CODE source and expectations default to HUMAN. Both commands use MLFLOW_TRACKING_USERNAME as the source ID when it is set, and otherwise use `mlflow-ts-cli`. The command prints the created assessment ID for retrieval, updates, and deletion. Metadata is supplied as a JSON object with string values. `update-assessment` can update a value, feedback rationale, and metadata together.

Evaluate existing traces with typed TypeScript scorers. Scorer results are saved as CODE feedback assessments, and scorer errors are recorded on their traces:

~~~ts
import type { MlflowTraceEvaluationScorer } from "mlflow-typescript";

export const scorers = [
  {
    name: "has-response",
    score: ({ trace }) => Boolean(trace.trace_info.response_preview),
  },
] satisfies readonly MlflowTraceEvaluationScorer[];
~~~

Compile the module to JavaScript and pass it to the CLI. Every exported scorer runs by default. Use `--scorers` to select a subset.

~~~sh
mlflow traces evaluate --trace-ids <trace-id>,<another-trace-id> \
  --scorer-module ./trace-scorers.js --output json
~~~

The SDK exposes the same workflow through `client.evaluateTraces({ traceIds, scorers })`.

## Manage run artifacts

List run artifacts as JSON, download a run path or artifact URI, and upload a file or directory through the tracking server:

~~~sh
mlflow artifacts list --run-id <run-id> --artifact-path model
mlflow artifacts download --run-id <run-id> --artifact-path model
mlflow artifacts download --artifact-uri s3://bucket/path/to/model --dst-path ./downloads
mlflow artifacts log-artifact --run-id <run-id> --local-file ./metrics.json
mlflow artifacts log-artifacts --run-id <run-id> --local-dir ./reports --artifact-path reports
~~~

The server streams artifact uploads to stream-capable stores and writes multipart parts to temporary files as they arrive. Each upload or part uses the configured `bodyLimit`, which defaults to 100 MiB. Multipart uploads can combine multiple parts into a larger artifact.

The client SDK logs Node `Readable` and Web `ReadableStream` data directly to run artifacts with `logStream`, alongside text, dictionaries, and tables. Dictionary paths ending in `.yaml` or `.yml` use YAML. Other paths use JSON. Table files use `.json` or `.parquet`, and repeated calls append rows to the existing table artifact. The following example logs each kind of artifact.

~~~ts
import { createReadStream } from "node:fs";

await client.logText(runId, "Training finished successfully.", "reports/summary.txt");
await client.logDict(runId, { learningRate: 0.01, epochs: 20 }, "config.json");
await client.logTable(runId, [{ epoch: 1, loss: 0.42 }, { epoch: 2, loss: 0.19 }], "metrics.json");
await client.logStream(runId, createReadStream("./model.bin"), "models/model.bin");
await client.logArtifact(runId, "./model.pkl", "models");
await client.logArtifacts(runId, "./reports", "reports");
const modelArtifactUri = await client.getArtifactUri(runId, "models/model.bin");
const localReportPath = await client.downloadArtifacts(runId, "reports");
const table = await client.loadTable(experimentId, "metrics.json", { runIds: [runId], extraColumns: ["run_id"] });
~~~

Inside `client.withRun(...)`, omit the run ID for text, dictionary, or table logging to use the active run. Table logging records the artifact in the run's `mlflow.loggedArtifacts` tag. `loadTable` combines matching tables from the experiment and returns their `columns` and `rows`; omit `runIds` to load all matching runs, and use `extraColumns` to include run fields such as `run_id`. File and directory helpers preserve their paths under the run artifact root; `downloadArtifacts` returns the local artifact path and defaults to a unique temporary directory. `client.getParentRun(runId)` retrieves a run's parent when one is recorded.

`client.getArtifactUri(runId, artifactPath?)` returns a run's artifact root or the absolute URI for a path beneath it. The fluent `getArtifactUri(artifactPath?)` uses the active run and starts one when needed.

Fluent logging calls use the active run, or create one and leave it active until `endRun()` when needed. `logInput({ dataset, context, tags, model })` records a dataset or model as a run input. `logArtifact(localPath, artifactPath?, runId?)` and `logArtifacts(localDirectory, artifactPath?, runId?)` can target an explicit run with the third argument.

The fluent `loadTable(artifactFile, options?)` reads a table across runs in the selected experiment, with optional `runIds` and `extraColumns`.

`activeRun()` returns the current run. `lastActiveRun()` returns the current run when one is active, or the most recently completed run in the current async context.

Set MLFLOW_TRACKING_URI to select the server and MLFLOW_WORKSPACE to select a workspace. The commands use the standard MLFLOW_TRACKING_TOKEN, MLFLOW_TRACKING_USERNAME, and MLFLOW_TRACKING_PASSWORD credentials. Downloads print the resulting local path and default to a unique temporary directory. Set `--dst-path` to choose another directory.

## Clean up deleted tracking data

`mlflow gc` permanently removes soft-deleted runs, experiments, and logged models together with their artifacts. Set `MLFLOW_BACKEND_STORE_URI` to the tracking server's backend URI, and set `MLFLOW_ARTIFACTS_DESTINATION` when the server proxies artifacts through object storage.

```sh
mlflow gc --older-than 30d
mlflow gc --workspace research --older-than 7d
mlflow gc --all-workspaces --older-than 30d
```

Supply `--run-ids`, `--experiment-ids`, and `--logged-model-ids` to narrow each resource category. By default, each category selects all soft-deleted records in the chosen workspace. Use `--jobs` to clean finalized prompt-optimization jobs or `--job-ids` to select specific jobs; job IDs enable job cleanup on their own. Age and ID filters apply together. Completed, failed, and canceled job records are eligible, and their tracking runs remain available. `--older-than` accepts combined day, hour, minute, and second durations such as `1d2h3m`, and the command reports cleanup totals for each workspace.

## Store artifacts in S3

The server can proxy artifacts to Amazon S3 or an S3-compatible service such as MinIO. Set `MLFLOW_ARTIFACTS_DESTINATION` to an `s3://bucket/prefix` URI; the server keeps the existing `mlflow-artifacts:/` client flow and stores objects under that bucket prefix.

```sh
MLFLOW_ARTIFACTS_DESTINATION=s3://my-bucket/mlflow-artifacts \
AWS_REGION=us-east-1 \
npm start
```

The AWS SDK uses its standard credential provider chain, including environment credentials, shared profiles, and workload roles. Set `MLFLOW_S3_ENDPOINT_URL` or `AWS_ENDPOINT_URL_S3` for an S3-compatible endpoint, `MLFLOW_S3_REGION`, `AWS_REGION`, or `AWS_DEFAULT_REGION` for the bucket region, and `MLFLOW_S3_FORCE_PATH_STYLE=true` when path-style requests are required:

```sh
MLFLOW_ARTIFACTS_DESTINATION=s3://mlflow/mlflow-artifacts \
MLFLOW_S3_ENDPOINT_URL=http://127.0.0.1:9000 \
MLFLOW_S3_REGION=us-east-1 \
MLFLOW_S3_FORCE_PATH_STYLE=true \
AWS_ACCESS_KEY_ID=minioadmin \
AWS_SECRET_ACCESS_KEY=minioadmin \
npm start
```

The Node client also accesses direct `s3://` run and logged-model artifact URIs. Listing, downloads, uploads, multipart transfers, presigned transfers, deletion, and model loading use the same AWS credentials and endpoint settings; artifact data transfers go directly to S3 while metadata requests use the tracking URI.

## Store artifacts in Google Cloud Storage

Set `MLFLOW_ARTIFACTS_DESTINATION` to a `gs://bucket/prefix` URI to proxy artifacts through Google Cloud Storage:

```sh
MLFLOW_ARTIFACTS_DESTINATION=gs://my-bucket/mlflow-artifacts \
npm start
```

The Google Cloud Storage client uses Application Default Credentials, including `GOOGLE_APPLICATION_CREDENTIALS` and workload identity. The server proxies artifact transfers, and the Node client also works directly with `gs://` run and logged-model artifact URIs for listings, streaming downloads, uploads, multipart transfers, signed transfers, deletion, and model loading. Signed URL generation uses Cloud Storage V4 signing; grant the signing identity `iam.serviceAccounts.signBlob` access for its service account.

`createMlflowServer({ artifactsDestination: "gs://my-bucket/mlflow-artifacts" })` enables the same backend in an embedded server. Named workspace roots and trace archive locations also accept `gs://` URIs.

## Store artifacts in Azure Blob Storage

Set `MLFLOW_ARTIFACTS_DESTINATION` to an MLflow `wasbs://container@account.blob.core.windows.net/prefix` URI to proxy artifacts through Azure Blob Storage:

```sh
AZURE_STORAGE_CONNECTION_STRING="DefaultEndpointsProtocol=https;AccountName=myaccount;AccountKey=...;EndpointSuffix=core.windows.net" \
MLFLOW_ARTIFACTS_DESTINATION=wasbs://mlflow@myaccount.blob.core.windows.net/mlflow-artifacts \
npm start
```

Azure credentials follow this order: `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_ACCESS_KEY`, then `DefaultAzureCredential`. Assign the identity used for data operations the Storage Blob Data Contributor role. The Node client uses the same settings for direct `wasbs://` run and logged-model artifacts, including listing, streaming downloads, uploads, multipart transfers, signed transfers, deletion, and model loading. Signed transfers use the account key when configured; `DefaultAzureCredential` can create user-delegation SAS URLs when its identity has permission to generate a user delegation key.

`createMlflowServer({ artifactsDestination: "wasbs://mlflow@myaccount.blob.core.windows.net/mlflow-artifacts" })` enables the backend in an embedded server. Named workspace roots and trace archive locations also accept Azure Blob URIs.

Embedded servers can configure S3-compatible, Google Cloud Storage, or Azure Blob Storage with `createMlflowServer({ artifactsDestination })`. Each adapter streams downloads, pages through listings, and provides signed upload and download URLs. Multipart and resumable uploads stream data directly to object storage.

Configure the listener and storage paths from the command line:

```sh
node dist/cli.js server \
  --host 127.0.0.1 \
  --port 5000 \
  --backend-store-uri sqlite:///./mlflow.db \
  --default-artifact-root ./mlflow-artifacts
```

Use `--artifacts-destination s3://my-bucket/mlflow-artifacts` for proxied S3-compatible storage, `gs://my-bucket/mlflow-artifacts` for Google Cloud Storage, or `wasbs://container@account.blob.core.windows.net/mlflow-artifacts` for Azure Blob Storage. Set `MLFLOW_S3_ENDPOINT_URL` for MinIO or another custom S3 endpoint.

The server can also be created directly from a Node.js application:

```ts
import { createMlflowServer } from "mlflow-typescript";

const server = createMlflowServer({
  host: "127.0.0.1",
  port: 5000,
  backendStoreUri: process.env.MLFLOW_BACKEND_STORE_URI ?? "./mlflow.db",
  artifactRoot: "./mlflow-artifacts",
});

await server.listen();
```

## Serve MLflow models

Serve standard MLflow `python_function` models with MLflow's Python scoring implementation, or package a JavaScript model module as a custom TypeScript flavor. Both runtimes accept a local directory or model artifacts selected with a `runs:/`, `models:/`, `mlflow-artifacts:/`, `s3://`, `gs://`, or `wasbs://` URI.

For `python_function` models, the server launches MLflow's model-serving command and prepares the model environment with `virtualenv` by default. Choose `uv`, `conda`, or `local` with `--env-manager`. `MLFLOW_PYTHON_EXECUTABLE` or `--python-executable` selects the Python interpreter that has the MLflow CLI installed. Its directory is also used to find supporting commands such as `uvicorn`. The scoring server supports MLflow JSON, CSV, and Parquet requests, including signature based input validation and prediction serialization. Set `MLFLOW_SCORING_SERVER_REQUEST_TIMEOUT` to configure the default inference time in seconds and `MLFLOW_MODEL_SERVER_STARTUP_TIMEOUT` to configure environment preparation time in seconds. `models serve --timeout <seconds>` overrides the inference timeout for one server.

Pass `--install-mlflow` to `models serve` or `models predict` to install the invoking MLflow version in a managed Python model environment.

Direct S3 model sources use the AWS credential and endpoint settings described in [Store artifacts in S3](#store-artifacts-in-s3). Direct GCS model sources use Google Cloud Application Default Credentials. Direct Azure model sources use the Azure credential settings described in [Store artifacts in Azure Blob Storage](#store-artifacts-in-azure-blob-storage).

```sh
npm run build
MLFLOW_PYTHON_EXECUTABLE=/path/to/python \
node dist/cli.js models serve --model ./python-model --port 5001 --env-manager virtualenv
```

The model server also loads `runs:/`, `models:/`, `mlflow-artifacts:/`, `s3://`, `gs://`, and `wasbs://` URIs before starting its listener. Its `/invocations`, `/ping`, `/health`, and `/version` routes follow the selected model runtime's scoring protocol.

Generate a Docker build context for a local or tracked model, or build an image directly. The image exposes model serving on port 8080 and includes the TypeScript runtime plus the Python environment manager selected for `python_function` models:

~~~sh
node dist/cli.js models generate-dockerfile --model ./model --output-directory ./container
docker build -t my-model ./container
docker run --rm -p 8080:8080 my-model

node dist/cli.js models build-docker --model-uri runs:/<run-id>/model --name my-model
~~~

Omit `--model` to generate a reusable image that loads a model mounted at `/opt/ml/model`. The CLI uses MLFLOW_TRACKING_URI and MLFLOW_WORKSPACE, plus the standard tracking credentials, when it stages a tracked model. Select `--env-manager` to set up `local`, `virtualenv`, `uv`, or `conda`; Java-based model flavors are detected when a bundled model needs Java, and `--install-java` enables it explicitly.

Run predictions for JSON or CSV input with `models predict`. Input defaults to stdin and predictions default to stdout; use paths to read and write files:

```sh
node dist/cli.js models predict \
  --model ./model \
  --input-path ./requests.json \
  --output-path ./predictions.json
```

Select CSV input with `--content-type csv`. The command supports the same local paths and MLflow model URIs as `models serve`, including Python and TypeScript flavors.

Prepare a Python model environment ahead of serving or prediction. Select the interpreter with `--python-executable` or `MLFLOW_PYTHON_EXECUTABLE`; the command defaults to MLflow's `virtualenv` environment manager:

```sh
node dist/cli.js models prepare-env \
  --model ./python-model \
  --env-manager uv \
  --install-mlflow
```

Omit `--env-manager` to use `virtualenv`; `--install-mlflow` adds the invoking MLflow version to the prepared environment.

Update the Python requirements saved with a local, run, logged-model, artifact, or direct cloud model URI:

```sh
node dist/cli.js models update-pip-requirements \
  --model-uri runs:/<run-id>/model \
  add "pandas>=2.2" "scikit-learn==1.5"
```

The command updates `requirements.txt` and the pip section in `conda.yaml` together. Use `remove` followed by package requirements to remove packages by name. Set `MLFLOW_TRACKING_URI` for remote tracking servers, or pass `--tracking-uri`; the client SDK exposes the same operation through `updateModelPipRequirements(modelUri, operation, requirements)`. To keep registered versions immutable, update the source run or logged model and register the updated artifact as a new version.

### TypeScript flavor

Package a JavaScript model module as a custom flavor in an MLflow model directory. The module can export a `predict` function, a predictor object, or a `loadModel` function that prepares a predictor from model artifacts.

`MLmodel`:

```yaml
flavors:
  typescript:
    entry_point: model.mjs
```

`model.mjs`:

```js
export function predict(inputs, context) {
  const threshold = Number(context.params?.threshold ?? 0.5);
  return inputs.map((row) => row[0] >= threshold);
}
```

Start the inference server and send a standard MLflow JSON request:

```sh
npm run build
node dist/cli.js models serve --model ./model --port 5001
```

Tracked model artifacts are downloaded before the listener starts and kept with the server for its lifetime. Set the tracking URI and any access credentials or workspace selection before serving a registered model version:

```sh
MLFLOW_TRACKING_URI=http://127.0.0.1:5000 \
node dist/cli.js models serve --model 'models:/fraud-detector/3' --port 5001
```

```sh
curl http://127.0.0.1:5001/invocations \
  -H 'Content-Type: application/json' \
  -d '{"inputs": [[0.2], [0.8]], "params": {"threshold": 0.6}}'
```

TypeScript flavor modules receive normalized JSON, CSV or Arrow inputs and a context with their model directory, input format, optional inference parameters, and an `AbortSignal`. The signal is aborted when a client disconnects or inference reaches `MLFLOW_SCORING_SERVER_REQUEST_TIMEOUT` (60 seconds by default); `models serve --timeout <seconds>` and the SDK's `timeoutSeconds` option can set a server-specific deadline. A deadline returns MLflow's 504 timeout response. Standard `inputs`, `instances`, dataframe, and CSV requests return a `predictions` object. Requests containing `messages`, `prompt`, or `input` return the model result directly and pass signature-declared parameters through the context.

When a model declares a parameter signature, serving fills in defaults, validates supplied values, and ignores undeclared parameters.

Declared input signatures validate column values and tensor shapes. Named columns are selected in signature order, and CSV values are converted to their declared scalar types. TypeScript predictors retain the request's input format.

Create the same server from a Node.js application:

```ts
import { createMlflowModelServer } from "mlflow-typescript";

const server = await createMlflowModelServer({ modelUri: "runs:/<run_id>/model", port: 5001 });
await server.listen();
```

For a `python_function` model, pass `pythonExecutable` to select the interpreter that runs the MLflow CLI and `envManager` to choose the model environment manager.

The SDK's `logMlflowModel` uploads a packaged model directory with its `MLmodel` flavor manifest. Use it for Python and other standard MLflow model flavors:

```ts
const model = await client.logMlflowModel(experimentId, {
  modelDirectory: "./python-model",
  modelType: "python_function",
  name: "fraud-detector",
});
```

For the custom TypeScript flavor, `logTypeScriptModel` also validates the entry point. The logged model can then be served by model ID:

```ts
const model = await client.logTypeScriptModel(experimentId, {
  modelDirectory: "./model",
  name: "fraud-detector",
});

const modelServer = await createMlflowModelServer({
  modelUri: `models:/${model.info.model_id}`,
  port: 5001,
});
await modelServer.listen();
```

The SDK uploads the model directory, records optional signatures and input examples, and finalizes the logged model after artifact transfer completes.

Pass `registeredModelName` to `logMlflowModel` or `logTypeScriptModel` to create a model version after the model upload. The destination registered model is created when needed.

```ts
await withRun(async () => {
  const model = await logMlflowModel({
    modelDirectory: "./python-model",
    name: "fraud-detector",
    registeredModelName: "fraud-detector",
  });
  console.log(model.info.registrations);
});
```

#### Arrow predictions

Install `arrow-typescript` alongside `mlflow-typescript` to send [Arrow IPC](https://arrow.apache.org/docs/format/Columnar.html#serialization-and-interprocess-communication-ipc) to a TypeScript model. The `mlflow-typescript/arrow` entry accepts a `Table` or a single `RecordBatch` and the full inference URL.

```ts
import { tableFromArrays } from "arrow-typescript";
import { invokeArrow } from "mlflow-typescript/arrow";

const input = tableFromArrays({ id: [9007199254740993n], distance: [9.5] });
const reply = await invokeArrow("http://127.0.0.1:5001/invocations", input, {
  format: "stream",
  signal: AbortSignal.timeout(10_000),
});
if (reply.format === "json") console.log(reply.predictions);
else console.table(reply.predictions.toArray());
```

The TypeScript flavor receives a `Table`, `context.inputFormat === "arrow"` and the signature's default parameters. A predictor can return a `Table` or `RecordBatch` to send Arrow back in the request format. Ordinary JavaScript predictions use the standard JSON envelope. For example, this entry point returns two columns and keeps every ID exact.

```js
export function predict(table) {
  return table.select(["id", "distance"]);
}
```

For direct HTTP requests use `application/vnd.apache.arrow.stream` or `application/vnd.apache.arrow.file`. The server buffers each request up to `bodyLimit` and applies that limit to each decoded batch. Send bounded batches for large datasets. The client also accepts `headers` and Arrow writer options in `ipc`. HTTP errors preserve the status, error code and response body on `MlflowError`.

Named column signatures select fields in signature order. Use signed Arrow integers up to 32 bits for `integer`, `int64` for `long`, and finite numeric columns for `float` and `double`. Boolean, string, datetime and binary signatures accept their corresponding Arrow types. Use `any` to pass a nested field through to the model. Tensor signatures use the JSON path.

For registered models with application dependencies, pass an existing project directory as `modelDownloadRoot` to `createMlflowModelServer`. Each download has its own temporary subdirectory, so model imports can resolve the project's installed packages. Closing the server removes that copy. The default parent is the system temporary directory.

## Protect the tracking server

The tracking server validates Host headers, applies browser CORS rules to API routes, and adds `X-Content-Type-Options: nosniff` and `X-Frame-Options: SAMEORIGIN`. Defaults allow localhost and private-network Host headers, localhost browser origins, and same-origin framing.

Configure the accepted domains and browser origins when serving the platform to a team:

```sh
MLFLOW_SERVER_ALLOWED_HOSTS='mlflow.internal:5000,localhost:*' \
MLFLOW_SERVER_CORS_ALLOWED_ORIGINS='https://console.example.com' \
npm start -- --host 0.0.0.0
```

The matching server options are `--allowed-hosts`, `--cors-allowed-origins`, and `--x-frame-options` (`SAMEORIGIN`, `DENY`, or `NONE`). `MLFLOW_SERVER_X_FRAME_OPTIONS` sets the same frame policy from the environment. Use `NONE` when embedding the UI in a notebook or another trusted application. Set `MLFLOW_SERVER_DISABLE_SECURITY_MIDDLEWARE=true` to delegate network protection to a fronting proxy that applies the server policy.

Enable bearer-token authentication from the environment:

```sh
MLFLOW_SERVER_TOKEN=replace-with-a-random-token npm start
```

For browser-based Basic authentication, set both credentials:

```sh
MLFLOW_SERVER_USERNAME=researcher MLFLOW_SERVER_PASSWORD=replace-with-a-password npm start
```

Static server authentication uses one credential mode at a time. `/health` and `/version` remain available for monitoring and service discovery. In token mode, the browser asks for a token when it first loads protected data and keeps it in that tab's session.

Enable persistent MLflow Basic authentication with an administrator account:

```sh
MLFLOW_AUTH_ENABLED=true \
MLFLOW_AUTH_ADMIN_USERNAME=admin \
MLFLOW_AUTH_ADMIN_PASSWORD='use-a-password-with-at-least-12-characters' \
npm start
```

On first startup, the server creates the initial administrator in the metadata database. Passwords use scrypt hashes. Native accounts authenticate with HTTP Basic; administrators can create accounts, list users, change account status, and update passwords through the REST API or `MlflowClient`. Standard accounts can read tracking data and update their own password. The native account store can run alongside a static bearer token or Basic credential.

Native authentication includes workspace-scoped roles and direct permission grants. The server seeds an `admin` role with workspace `MANAGE` and a `user` role with workspace `USE`; assign a role to each account that needs access to a named workspace. Within a workspace the account can enter, unmatched resources are readable by default. `READ`, `USE`, `EDIT`, and `MANAGE` grant increasing access, while `DENY` takes precedence over matching grants. Granular checks cover experiments, runs, registered models, model versions, and their artifact access.

Create an editor for one experiment and assign it to an account:

```ts
const admin = new MlflowClient({
  trackingUri: "http://127.0.0.1:5000",
  username: "admin",
  password: process.env.MLFLOW_AUTH_ADMIN_PASSWORD!,
});

const userRole = (await admin.listAuthRoles("default")).find((role) => role.name === "user")!;
const experimentEditor = await admin.createAuthRole("experiment-editor", "default");
await admin.addAuthRolePermission(experimentEditor.id, "experiment", "42", "EDIT");
await admin.assignAuthRole("analyst", userRole.id, "default");
await admin.assignAuthRole("analyst", experimentEditor.id, "default");
```

## Use isolated workspaces

Enable named workspaces with `MLFLOW_ENABLE_WORKSPACES=true` or `--enable-workspaces`. Existing deployments continue to use the `default` workspace. Named workspaces keep metadata in a dedicated SQLite database or a PostgreSQL, MySQL, or SQL Server schema, and use a workspace-specific artifact directory or object-storage prefix.

```sh
MLFLOW_ENABLE_WORKSPACES=true npm start
```

Configure server authentication before issuing workspace access tokens. The configured server credential has platform administrator access. Create a workspace and a scoped token with the client, then select that workspace through the `workspace` option or `MLFLOW_WORKSPACE` environment variable:

```ts
import { MlflowClient } from "mlflow-typescript";

const trackingUri = "http://127.0.0.1:5000";
const admin = new MlflowClient({
  trackingUri,
  token: process.env.MLFLOW_SERVER_TOKEN!,
});
await admin.createWorkspace({ name: "research", description: "Model research" });
const accessToken = await admin.createWorkspaceAccessToken("research", {
  name: "training-client",
  role: "editor",
});

const research = new MlflowClient({
  trackingUri,
  token: accessToken.token,
  workspace: "research",
});
const experimentId = await research.createExperiment("forecasting");
```

Workspace-scoped requests send `X-MLFLOW-WORKSPACE`. `viewer` tokens can read MLflow resources, `editor` tokens can read and write them, and `admin` tokens can also create, list, and revoke tokens for that workspace. Token values are returned when created; the server stores their hashes. Use `defaultArtifactRoot` when creating a workspace to choose a local directory, an `s3://bucket/prefix`, `gs://bucket/prefix`, or `wasbs://container@account.blob.core.windows.net/prefix` location. With a custom artifact store, provide `workspaceArtifactStoreFactory`; it receives the workspace name and resolved artifact location so each workspace can receive its own store.

With workspaces enabled, use **Workspaces** in the browser UI to create workspaces, edit their descriptions and artifact roots, and issue or revoke scoped tokens. The token secret is displayed once at creation time. The default workspace stays available as the server's primary tracking space.

## Track experiments from TypeScript

Use the fluent API to select an experiment, search experiments or runs, and share an active run and configured client:

```ts
import { logMetric, logParam, searchRuns, setExperiment, setTrackingUri, withRun } from "mlflow-typescript";

setTrackingUri("http://127.0.0.1:5000");
await setExperiment("forecasting");

const { items: recentRuns } = await searchRuns({ maxResults: 20 });

const runId = await withRun(async (run) => {
  await logParam("model", "linear-regression");
  await logMetric("mae", 0.42, { step: 1 });
  return run.info.run_id;
});
```

The default fluent client reads `MLFLOW_TRACKING_URI`, `MLFLOW_TRACKING_TOKEN`, `MLFLOW_TRACKING_USERNAME`, and `MLFLOW_TRACKING_PASSWORD`; its default URI is `http://127.0.0.1:5000`. `configureMlflow(options)` replaces the client configuration, and `getMlflowClient()` provides direct access to the full client API. `searchExperiments(options?)` returns paginated experiment results. `searchRuns(options?)` returns paginated runs for the active experiment, or the configured environment or server default; pass `experimentIds`, `experimentNames`, or `searchAllExperiments: true` to select other experiments. `setExperimentTag`, `setExperimentTags`, and `deleteExperimentTag` manage metadata on the selected experiment. `deleteRun` and `deleteExperiment` mark records deleted, and their `restoreRun` and `restoreExperiment` counterparts restore them. `withRun` scopes the active run to its async callback, so active-run logging works across awaited calls and concurrent tasks. Fluent logging calls outside a run create one and leave it active until `endRun()`. `setTag`, `setTags`, and `deleteTag` use the active run and create one if needed; use `setRunTag(runId, key, value)` and `deleteRunTag(runId, key)` for an explicit run. Pass a run ID first to `logMetric`, `logParam`, `logBatch`, `logText`, `logDict`, or `logTable` to log explicitly; `logArtifact` and `logArtifacts` accept a run ID as their third argument.

Use `logMetrics`, `logParams`, and `setTags` to send a group of updates together. Metric options such as `step`, `timestamp`, `modelId`, and dataset metadata apply to every metric in the call. Each helper also accepts a run ID as its first argument for explicit-run logging.

```ts
import { logMetrics, logParams, setTags, withRun } from "mlflow-typescript";

await withRun(async () => {
  await logParams({ algorithm: "linear-regression", epochs: 100 });
  await logMetrics({ mae: 0.42, rmse: 0.61 }, { step: 100 });
  await setTags({ dataset: "daily-sales", phase: "validation" });
});
```

For a manual lifecycle, `startRun(options)` returns the active run and `endRun()` finalizes it. Pass `"FAILED"` or `"KILLED"` to `endRun(status)` to record another terminal status. The active run follows the current async context, including across awaited logging calls. For parallel workflows, `withRun` scopes each callback to its own active run.

```ts
import { endRun, logMetrics, startRun } from "mlflow-typescript";

const run = await startRun({ runName: "manual-validation" });
try {
  await logMetrics({ accuracy: 0.98 }, { step: 1 });
} catch (error) {
  await endRun("FAILED");
  throw error;
}
await endRun();
console.log(run.info.run_id);
```

```ts
import { MlflowClient } from "mlflow-typescript";

const client = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
await client.setExperiment({ experimentName: "forecasting" });

const result = await client.withRun(async (run) => {
  const runId = run.info.run_id;
  await client.logParam(runId, "model", "linear-regression");
  await client.logMetric(runId, "mae", 0.42, { step: 1 });
  await client.setTag(runId, "dataset", "daily-sales");
  return { runId };
});

console.log(result.runId);
```

## Explore a local demo

Start a persistent tracking server with sample runs, metrics, traces, an evaluation dataset, and a versioned prompt:

```sh
npm run build
node dist/cli.js demo
```

The demo stores its SQLite database and artifacts in `./mlflow-demo/`, then opens the tracking UI. Use `--port 0` to select an available port, `--no-browser` to keep the UI link in the terminal, or `--refresh` to recreate the local demo data. Set `MLFLOW_TRACKING_URI` or pass `--tracking-uri <uri>` to seed an existing tracking server; `--refresh` then clears only records tagged as demo data.

Print runtime, environment, dependency, and tracking-server diagnostics with:

```sh
node dist/cli.js doctor --mask-envs
```

The command checks the configured tracking server with a read-only server-info request. Use `--tracking-uri <uri>` to inspect another server; `--mask-envs` hides every `MLFLOW_*` environment variable value in the report.

For a complete dependency-free training flow, start the server, build the package, and run the example:

```sh
npm run build
node examples/train.mjs
```

The example trains a small linear regression model, logs its parameters and metrics, saves a TypeScript-flavor model, and prints its `models:/<model_id>` URI for serving. Set `MLFLOW_TRACKING_URI` and `MLFLOW_EXPERIMENT_NAME` to select the server and experiment.

`withRun` records a successful completion as `FINISHED` and records callback errors as `FAILED`. Use `createRun` and `updateRun` when you want to manage run lifecycle explicitly.

### Generate demo data through the API

Use `POST /api/3.0/mlflow/demo/generate` to populate the MLflow Demo experiment. The optional `features` list selects prompts, traces, custom views, saved views, evaluation, judges, issues, and review queues.

```sh
curl http://127.0.0.1:5000/api/3.0/mlflow/demo/generate \
  -H 'Content-Type: application/json' \
  -d '{"features":["traces","evaluation","review_queues"]}'
```

Evaluation, issues, and review queues also prepare their sample traces. Repeated requests reuse generated features. Use `POST /api/3.0/mlflow/demo/delete` to remove demo-owned data. With native authentication, generation requires workspace USE access and the relevant resource permissions. Deletion requires workspace MANAGE access.

## Log system metrics

Enable MLflow-compatible CPU, memory, disk, network, and available GPU metrics for a run with `logSystemMetrics`. Metrics use the `system/` prefix and are sampled every 10 seconds by default:

```ts
await client.withRun({ logSystemMetrics: true }, async () => {
  await trainModel();
});
```

Set `MLFLOW_ENABLE_SYSTEM_METRICS_LOGGING=true` or call `enableSystemMetricsLogging()` to enable sampling for all runs. `logSystemMetrics: false` disables it for one run, and `disableSystemMetricsLogging()` disables it globally. Use `setSystemMetricsSamplingInterval(seconds)`, `setSystemMetricsSamplesBeforeLogging(count)`, and `setSystemMetricsNodeId(id)` to configure sampling and label metrics from distributed workers. The corresponding environment variables are `MLFLOW_SYSTEM_METRICS_SAMPLING_INTERVAL`, `MLFLOW_SYSTEM_METRICS_SAMPLES_BEFORE_LOGGING`, and `MLFLOW_SYSTEM_METRICS_NODE_ID`.

## Route model requests through AI Gateway

Create an encrypted provider secret, a reusable model definition, and an endpoint. The endpoint name becomes the model value used by Gateway invocations:

```ts
const secret = await client.createGatewaySecret({
  secret_name: "openai-production",
  provider: "openai",
  secret_value: { api_key: process.env.OPENAI_API_KEY ?? "replace-with-provider-key" },
});

const model = await client.createGatewayModelDefinition({
  name: "small-chat-model",
  secret_id: secret.secret_id,
  provider: "openai",
  model_name: "gpt-4o-mini",
  input_cost_per_token: 0.00000015,
  output_cost_per_token: 0.0000006,
});

const endpoint = await client.createGatewayEndpoint({
  name: "chat",
  model_configs: [{ model_definition_id: model.model_definition_id, linkage_type: "PRIMARY" }],
  usage_tracking: true,
});

const response = await client.invokeGateway(endpoint.name, {
  messages: [{ role: "user", content: "Summarize this experiment." }],
});
```

For Google Gemini, set the provider to `"gemini"` and save a Gemini API key as the provider secret. Gateway uses Google's official OpenAI-compatible API URL by default; set `auth_config.api_base` when you need a custom endpoint. Gemini chat and streaming requests use the Gateway invocation routes, and embeddings use the OpenAI-compatible embeddings route.

Discover providers, model capabilities, pricing, and authentication fields with `listGatewaySupportedProviders()`, `listGatewaySupportedModels(provider)`, and `getGatewayProviderConfig(provider)`. `getGatewaySecretsConfig()` reports the server's secret-storage configuration. The bundled catalog works offline. Set `MLFLOW_MODEL_CATALOG_URI` to a catalog directory over HTTP, HTTPS, or `file://` to refresh model details, using the bundled data as a fallback during provider catalog outages. `MLFLOW_MODEL_CATALOG_CACHE_TTL` controls caching in seconds. Set `MLFLOW_GATEWAY_ALLOWED_PROVIDERS` to a comma-separated list to restrict discovery and invocation. Providers with an OpenAI-compatible API can use `auth_config.api_base` for their endpoint.

Use `getJob(jobId)` and `cancelJob(jobId)` to read or cancel a prompt optimization job through MLflow's generic job API. The response includes status, progress, and the completed result.

Set Gateway model prices in USD per token when creating or updating a model definition. Use the provider’s current rates. Budget enforcement requires both input and output rates. You can also set separate rates for cache reads and cache creation.

A `REJECT` policy blocks subsequent requests once spending exceeds the limit. The server checks both required rates before calling the provider and rejects requests if either is absent. When a successful response omits usage, spending becomes uncertain, so subsequent requests stay paused for the rest of that budget window.

Create a monthly endpoint budget with an alert or hard limit:

```ts
const budget = await client.createGatewayBudgetPolicy({
  budget_amount: 50,
  duration: { unit: "MONTHS", value: 1 },
  target_scope: "ENDPOINT",
  target_value: endpoint.endpoint_id,
  budget_action: "REJECT",
});

const currentWindows = await client.listGatewayBudgetWindows();
console.log(budget.budget_policy_id, currentWindows);
```

Budget windows use fixed UTC intervals. `ALERT` sends one `budget_policy.exceeded` webhook per window and keeps requests flowing. `REJECT` sends the same event and returns HTTP 429 for requests arriving after spend has exceeded the limit. Global, workspace, endpoint, and user scopes are supported. Workspace-scoped policies use the default workspace on this single-workspace server. User policies use the `X-MLFLOW-USER` header, or the username from HTTP Basic authentication.

Attach scorer-backed guardrails to run instruction judges before requests reach a model or after non-streaming responses return. Register the instruction judge with its Gateway model URI, then attach the version you want to enforce:

```ts
const scorer = await client.registerScorer("0", "request-policy", JSON.stringify({
  name: "request-policy",
  instructions_judge_pydantic_data: {
    instructions: "Return yes when {{ inputs }} contains no personal information; otherwise return no with a brief rationale.",
    model: "gateway:/policy-judge",
    feedback_value_type: { type: "string" },
  },
}));

const guardrail = await client.createGatewayGuardrail({
  name: "request privacy",
  scorer_id: scorer.scorer_id,
  scorer_version: scorer.scorer_version,
  stage: "BEFORE",
  action: "VALIDATION",
});

await client.addGatewayGuardrailToEndpoint(endpoint.endpoint_id, guardrail.guardrail_id, 0);
```

Guardrails run in their configured order. `VALIDATION` returns a clear request error when the judge rejects content; `SANITIZATION` sends the flagged payload to an action endpoint and continues with the rewritten payload. Post-response checks run for non-streaming calls. Judge and sanitizer calls use regular Gateway routing, budget checks, and usage tracking.

Gateway supports OpenAI-compatible providers, native OpenAI and Anthropic connections, Google Gemini through its official OpenAI-compatible API, weighted traffic routing, ordered fallbacks, endpoint bindings to MLflow resources, OpenAI and Anthropic API routes, and MLflow traces for usage tracking. Secret values stay encrypted in storage and appear masked in resource responses. Custom provider connections use HTTPS and public addresses by default. Configure private or HTTP upstreams with `MLFLOW_GATEWAY_API_BASE_ALLOW_PRIVATE_IPS=true` and `MLFLOW_GATEWAY_API_BASE_ALLOWED_SCHEMES=http,https` when those connections are part of your deployment.

Record model metadata in a run's MLflow model history:

```ts
await client.recordLoggedModel(runId, {
  artifact_path: "model",
  flavors: { python_function: { loader_module: "mlflow.pyfunc.model" } },
  utc_time_created: new Date().toISOString(),
  run_id: runId,
});
```

## Capabilities

- Experiment creation, search, rename, lifecycle management, and tags.
- Run creation, search, lifecycle management, metrics, parameters, tags, and metric history.
- Bulk metric history and bounded, step-filtered metric history with responsive charts in run details.
- Paginated search with MLflow-style filters and sort expressions.
- Dataset summaries logged as run inputs, plus the registered evaluation dataset catalog.
- Filesystem, S3-compatible, Google Cloud Storage, and Azure Blob Storage artifact storage served through the MLflow artifact proxy API.
- Signed object-storage artifact transfers through the REST API and typed client SDK.
- Public health and package-version endpoints for service monitoring and discovery.
- Host-header validation, configurable browser origins, cross-origin write protection, and clickjacking/MIME-sniffing response headers.
- MLflow server capability discovery through the 3.0 server-info endpoint and typed client method.
- MLflow AI Gateway secret, model-definition, endpoint, and resource-binding APIs with encrypted OpenAI, Anthropic, and Gemini credentials, generic OpenAI-compatible providers, traffic routing, fallback, invocation routes, trace-based usage tracking, and browser management.
- MLflow AI Gateway USD budget policies for global, workspace, endpoint, and user scopes, with fixed UTC windows, per-model token pricing, limit enforcement, exceedance webhooks, REST routes, and typed client methods.
- MLflow AI Gateway scorer-backed instruction guardrails with a browser catalog, ordered endpoint attachment, pre-request and post-response validation, sanitization actions, REST routes, and typed client methods.
- Persistent prompt optimization jobs powered by configurable TypeScript optimizers, with dataset paging, job progress, cancellation, recovery states, and newly registered prompt versions.
- Browser UI for experiment runs, traces, logged models, artifacts, and registered models.
- Logged models with model artifacts, params, tags, metric association, dataset-scoped search, and run input/output lineage.
- Registered models, version history, model aliases, and stage transitions.
- MCP server registry with semantic versions, lifecycle status, aliases, tags, search, and access endpoints.
- Experimental MLflow Skills Registry resources for metadata, search, Git/OCI/ZIP source pointers, local archive uploads, client-side source fetching, artifact-backed retrieval, bulk Git registration, version status, aliases, tags, and typed client methods.
- OTLP/HTTP trace ingestion in JSON and protobuf formats, with gzip and deflate support.
- OpenTelemetry GenAI input and output previews, LLM span classification, and token usage for spans using the standard GenAI semantic conventions.
- Searchable trace and span storage, MLflow V2 and V3 trace APIs, and typed client methods.
- Browser and client workflows for trace issue management, with categories, severity, metadata, trace counts, and paginated search.
- MLflow V3 review queues with experiment-scoped reviewer groups, question schemas, trace membership, shared review status, and a browser review workflow.
- Browser and client controls for asynchronous issue detection, with a built-in deterministic trace-error detector, an opt-in AI Gateway detector, configurable TypeScript detectors, persistent status, idempotent starts, bounded concurrency, and cancellation.
- Persistent fixed-interval issue detection schedules with restart recovery, REST routes, typed client methods, and browser management.
- Retention for original trace export batches.
- Bearer token and HTTP Basic authentication in the client SDK, custom headers, timeouts, and typed API errors.
- SQLite, PostgreSQL, MySQL, and SQL Server metadata persistence with schema creation on server startup.

## MLflow API compatibility

The server exposes MLflow 2.0 tracking and model registry routes, MLflow artifact routes, and MLflow 3.0 APIs for traces, prompts, prompt optimization jobs, logged models, scorers, evaluation datasets, review workflows, Skills Registry metadata and uploaded content, AI Gateway resources, budget policies, and scorer-backed guardrails. Run and logged-model transfers follow each entity's recorded artifact URI across filesystem, S3, Google Cloud Storage, and Azure Blob Storage. Artifact compatibility includes the legacy run download and upload paths, model-version downloads, and trace data and attachment downloads. Model-version sources cover runs, logged models, nested model versions, local artifact directories, and cloud object storage; local and proxied sources are checked against their source entity's artifact root. Alias, stage, and latest model URIs resolve to a specific version when a new model version is created. MLflow REST routes also accept the corresponding `/ajax-api/...` paths used by the web UI. The proxied artifact API lists run and logged-model directories by artifact URI path. Model-version searches accept up to 200,000 results per page. The SDK pulls registered Git, OCI, ZIP, and uploaded artifact sources on the client machine. Gateway invocations support MLflow's unified request route and OpenAI-compatible chat, embeddings, and Responses routes, plus OpenAI and Anthropic passthrough routes. OTLP trace exporters can send to `/v1/traces`. Use `client.getServerInfo()` to discover server and artifact capabilities before enabling optional client workflows.

### Query with GraphQL

Send a JSON request to `POST /graphql` to query experiments, runs, model versions, artifacts, and metric history. Search runs and datasets through the mutation type. The endpoint supports variables, fragments, and schema introspection.

```sh
curl http://127.0.0.1:5000/graphql \
  -H 'Content-Type: application/json' \
  -d '{"query":"{ mlflowGetExperiment(input: { experimentId: \"0\" }) { experiment { experimentId name } } }"}'
```

GraphQL requests use the same authentication and workspace permissions as the REST API. Query depth, root fields, and aliases are bounded. Set `MLFLOW_SERVER_GRAPHQL_MAX_ROOT_FIELDS` and `MLFLOW_SERVER_GRAPHQL_MAX_ALIASES` to adjust the latter two limits.

## Skills Registry

Register a gzip-compressed tar archive of a local Skill directory. The server stores its files in the configured artifact store and returns the content digest and `mlflow-artifacts:/` source URI.

```ts
import { readFile } from "node:fs/promises";
import { MlflowClient } from "mlflow-typescript";

const client = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
const archive = new Uint8Array(await readFile("./summarize-text.tar.gz"));
const version = await client.uploadSkillArchive("summarize-text", archive, { status: "active" });
const skillFile = await client.downloadSkillArtifact("summarize-text", version.version, "SKILL.md");
```

Use `client.listSkillArtifacts(name, version)` to browse files in an uploaded version. The same APIs work with filesystem, S3-compatible, and Google Cloud Storage artifact storage.

Pull a registered version, alias, or the current latest version into a new or empty directory. The client checks the registered content digest when the version has one before publishing the files.

```ts
const destination = await client.pullSkill("skills:/summarize-text@latest", "./pulled-summarize-text");
console.log(`Pulled Skill files to ${destination}`);
```

Git pulls use the local Git credential configuration, OCI pulls use Docker or container registry credentials, ZIP sources use public HTTP or HTTPS URLs, and uploaded MLflow content uses the client's tracking credentials. Set `maxContentBytes` in the third argument to choose a content limit.

## Batch logging

```ts
await client.logBatch(runId, {
  metrics: [
    { key: "mae", value: 0.42, timestamp: Date.now(), step: 1 },
    { key: "rmse", value: 0.61, timestamp: Date.now(), step: 1 },
  ],
  params: [{ key: "model", value: "linear-regression" }],
  tags: [{ key: "dataset", value: "daily-sales" }],
});
```

The client splits large batches into sequential requests using MLflow's entry and payload size limits. Each request is committed separately, so earlier chunks remain logged if a later request fails. The server applies the limits to each request.

## Search and pagination

```ts
const { items: runs, nextPageToken } = await client.searchRuns({
  experimentIds: [experimentId],
  filter: "metrics.mae < 0.5",
  orderBy: ["metrics.mae ASC"],
  maxResults: 100,
});

const nextPage = nextPageToken
  ? await client.searchRuns({ experimentIds: [experimentId], maxResults: 100, pageToken: nextPageToken })
  : undefined;
```

Fetch a shared metric across runs, or use bounded metric history for responsive charts. Step bounds are inclusive and must be supplied together.

```ts
const metricHistory = await client.getMetricHistoryBulk([runId], "loss", { maxResults: 25_000 });
const history = await client.getMetricHistoryBulkInterval(
  [runId],
  "loss",
  { maxResults: 320, startStep: 0, endStep: 1000 },
);
```

The server accepts up to 100 runs and samples at most 2,500 history points per run. It keeps the first point in each SQL bucket and the final point, following MLflow's SQL tracking store. With `maxResults: 1`, it returns the final point. The browser uses this endpoint to draw responsive metric charts in run details.

## Artifacts

```ts
const { items: files } = await client.listArtifacts(runId);
await client.uploadArtifact(runId, "reports/summary.json", JSON.stringify({ score: 0.98 }), "application/json");
const bytes = await client.downloadArtifact(runId, "reports/summary.json");
```

Log an encoded image from bytes, a `Blob`, or a local file. Use `artifactFile` for a saved artifact, or `key` and `step` to record a time series with a full-resolution PNG and a 256-pixel WebP preview:

```ts
import { openAsBlob } from "node:fs";

await client.logImage(runId, await openAsBlob("./confusion-matrix.png"), {
  artifactFile: "evaluation/confusion-matrix.png",
});
await client.logImage(runId, "./validation-epoch.png", { key: "validation/confusion-matrix", step: epoch });
```

The fluent `logImage(image, options)` form uses the active run or starts one when needed. Time-stepped images use MLflow's `images/` artifact layout, set the `mlflow.loggedImages` run tag, and appear in the run detail image viewer with a step selector.

The server stores each run's artifacts under the configured artifact root and exposes uploads, downloads, deletion, and listing through the tracking API.

Model-version artifact downloads also accept `presigned=true`. When the configured artifact store supports signed URLs, the response includes the download URL, required headers, and file size when available.

When the server uses S3-compatible or Google Cloud Storage, transfer large artifacts directly with short-lived signed URLs:

```ts
import { openAsBlob } from "node:fs";

await client.uploadArtifactPresigned(runId, "models/classifier.bin", await openAsBlob("./classifier.bin"));
const bytesFromObjectStorage = await client.downloadArtifactPresigned(runId, "models/classifier.bin");
```

Logged model artifacts also support presigned uploads and downloads through `uploadLoggedModelArtifactPresigned` and `downloadLoggedModelArtifactPresigned`.

Stream large downloads or write them directly to a file:

```ts
const stream = await client.downloadArtifactStream(runId, "models/classifier.bin");
for await (const chunk of stream) {
  process.stdout.write(chunk);
}

await client.downloadArtifactToFile(runId, "models/classifier.bin", "./classifier.bin");
await client.downloadLoggedModelArtifactToFile(model.info.model_id, "classifier.bin", "./classifier.bin");
```

For large files, upload from a file-backed `Blob` in bounded parts:

```ts
import { openAsBlob } from "node:fs";

await client.uploadArtifactMultipart(runId, "models/classifier.bin", await openAsBlob("./classifier.bin"));
await client.uploadLoggedModelArtifactMultipart(model.info.model_id, "classifier.bin", await openAsBlob("./classifier.bin"));
```

Multipart uploads are available for run and logged-model artifacts. The SDK completes the artifact after all parts have been uploaded, and unfinished upload sessions expire after 24 hours.

## Logged models and lineage

Create a logged model, upload its files, associate data and metrics with the training run, then mark the model ready:

```ts
const run = await client.createRun(experimentId, { runName: "classifier-training" });
const model = await client.createLoggedModel(experimentId, {
  name: "customer-classifier",
  modelType: "Classifier",
  sourceRunId: run.info.run_id,
  params: [{ key: "algorithm", value: "logistic-regression" }],
});

await client.logInputs(run.info.run_id, {
  datasets: [{
    dataset: {
      name: "customer-holdout",
      digest: "v1",
      source_type: "file",
      source: "data/holdout.csv",
    },
    tags: [{ key: "context", value: "evaluation" }],
  }],
});
await client.logMetric(run.info.run_id, "accuracy", 0.98, {
  step: 1,
  modelId: model.info.model_id,
  datasetName: "customer-holdout",
  datasetDigest: "v1",
});
await client.uploadLoggedModelArtifact(model.info.model_id, "model.json", JSON.stringify({ version: 1 }), "application/json");
await client.logOutputs(run.info.run_id, [{ model_id: model.info.model_id, step: 1 }]);
await client.finalizeLoggedModel(model.info.model_id, "LOGGED_MODEL_READY");
await client.updateRun(run.info.run_id, { status: "FINISHED", endTime: Date.now() });

const { items: candidates } = await client.searchLoggedModels({
  experimentIds: [experimentId],
  filter: "metrics.accuracy >= 0.95",
  datasets: [{ datasetName: "customer-holdout", datasetDigest: "v1" }],
  orderBy: [{ fieldName: "metrics.accuracy", ascending: false }],
});
```

Logged model artifacts use the same local artifact root as run artifacts. The client can list, upload, download, and delete logged model files; model metadata and run lineage are stored in the configured metadata backend.

The fluent logged-model helpers use the selected experiment and active run by default. `logMlflowModel` and `logTypeScriptModel` upload packaged model directories and return the ready model; `initializeLoggedModel` creates a pending model for custom uploads, and `finalizeLoggedModel` records its final status. `createExternalModel` records a model whose artifacts live outside MLflow. `lastLoggedModel()` returns the latest model created through the fluent API, and `searchLoggedModels(options?)` searches the selected experiment unless `experimentIds` are supplied. Use `setLoggedModelTags`, `deleteLoggedModelTag`, and `logModelParams` to manage its metadata; `logModelParams` uses the active model selected by `setActiveModel` unless a model ID is supplied.

```ts
import {
  lastLoggedModel,
  logMlflowModel,
  logModelParams,
  searchLoggedModels,
  setActiveModel,
  setLoggedModelTags,
  withRun,
} from "mlflow-typescript";

await withRun(async () => {
  const model = await logMlflowModel({ modelDirectory: "./python-model", name: "fraud-detector" });
  setActiveModel(model.info.model_id);
  await logModelParams({ framework: "scikit-learn" });
  await setLoggedModelTags(model.info.model_id, { stage: "candidate" });
  console.log((await lastLoggedModel())?.info.model_id);
});

const { items: models } = await searchLoggedModels({ filter: "name = 'fraud-detector'" });
```

Use `withRun` to scope a run to an asynchronous workflow. Metrics and parameters can use the active run ID implicitly, and traces created in the callback link to the run. Set `nested: true` to create a child run under the current run, or pass `parentRunId` to create a child under another active run:

```ts
await client.withRun(experimentId, {
  runName: "classifier-training",
  description: "Train the classifier and validate its accuracy.",
}, async (run) => {
  await client.logParam("algorithm", "logistic-regression");
  await client.logMetric("accuracy", 0.98, { step: 1 });
  await client.withRun(experimentId, { runName: "validation", nested: true }, async (childRun) => {
    await client.logMetric("validation.accuracy", 0.98);
    console.log(run.info.run_id, childRun.info.run_id);
  });
});
```

Use either `description` in `WithRunOptions` or the `mlflow.note.content` tag for run notes. Supply just one of the two. An explicit `parentRunId` must identify a `RUNNING` run in the same experiment. Nested `withRun` calls use the active run as their parent.

To resume a run, pass `{ runId }` in `WithRunOptions` or set `MLFLOW_RUN_ID` for the next top-level `withRun` call. The client clears the environment variable after using it. A resumed run keeps its experiment and logged data, returns to `RUNNING` and clears its previous end time. A supplied `runName` updates the name, and supplied tags update the corresponding keys.

`setExperiment({ experimentId })` selects an existing experiment for the client; `setExperiment({ experimentName })` finds or creates one. `withRun(work)` uses that active selection, then `MLFLOW_EXPERIMENT_NAME`, `MLFLOW_EXPERIMENT_ID`, or the default experiment (`0`). If both environment variables are set, `MLFLOW_EXPERIMENT_NAME` takes precedence. An explicit experiment ID in `withRun` takes precedence.

### Model signatures and input examples

Add a model signature and an input example to an uploaded model. The client updates the model's `MLmodel` file and writes the standard example JSON artifacts:

```ts
await client.updateLoggedModelMetadata(model.info.model_id, {
  signature: {
    inputs: [{ name: "income", type: "double" }],
    outputs: [{ type: "long" }],
    params: [{ name: "threshold", type: "double", default: 0.5 }],
  },
  inputExample: {
    type: "dataframe",
    data: {
      columns: ["income"],
      index: [0],
      data: [[64000]],
    },
  },
});
```

Signatures support column and tensor schemas, including nested array, object, and map types. Input examples support dataframe split data, JSON inputs, and arrays; an optional `servingInput` supplies a custom serving payload. Pass `signature: null` or `inputExample: null` to clear that metadata.

## Traces

The server accepts OTLP/HTTP exports at `/v1/traces`. JSON and protobuf payloads can be sent directly with the client:

```ts
await client.exportTraces(
  experimentId,
  JSON.stringify({
    resourceSpans: [{
      scopeSpans: [{
        spans: [{
          traceId: "0123456789abcdef0123456789abcdef",
          spanId: "0123456789abcdef",
          name: "predict",
          kind: 1,
          startTimeUnixNano: "1735689600000000000",
          endTimeUnixNano: "1735689600100000000",
        }],
      }],
    }],
  }),
  { contentType: "application/json" },
);
```

OpenTelemetry exporters can send trace batches to the same endpoint using the `x-mlflow-experiment-id` header. The server stores each accepted batch in the tracking database.

Trace previews use the root span’s `mlflow.spanInputs` and `mlflow.spanOutputs` when supplied. For OpenTelemetry GenAI spans, opt in with `gen_ai.input.messages` and `gen_ai.output.messages`. MLflow selects the earliest input and latest output by span start time, then span ID, even when spans arrive in separate batches. Repeated span IDs update the existing span and its searchable attributes.

A span with `gen_ai.operation.name` set to `embeddings` appears in searches for `span.type = 'EMBEDDING'` and in metrics grouped by `span_type`. Standard operation names identify chat, agent, embedding, tool, and LLM spans. GenAI token usage is available to trace metrics, including for telemetry from the Vercel AI SDK.

For a Next.js app using Vercel AI SDK, configure the OTLP exporter for the tracking server and enable telemetry on generation calls:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT="http://127.0.0.1:5000"
export OTEL_EXPORTER_OTLP_TRACES_HEADERS="x-mlflow-experiment-id=1"
export OTEL_EXPORTER_OTLP_TRACES_PROTOCOL="http/protobuf"
```

Register OpenTelemetry in the Next.js `instrumentation.ts` file, then pass `experimental_telemetry: { isEnabled: true }` to `generateText` or `streamText`. The MLflow server receives the generated trace hierarchy and token usage through `/v1/traces`.

Search traces by experiment and filter, then fetch a trace with its OpenTelemetry spans:

```ts
const { items: traces, nextPageToken } = await client.searchTraces({
  experimentIds: [experimentId],
  filter: "trace.status = 'ERROR' AND trace.execution_time_ms > 1000",
  includeSpans: false,
});

if (traces[0] !== undefined) {
  const trace = await client.getTrace(traces[0].trace_info.trace_id);
  console.log(trace.trace_info.trace_id, trace.spans[0]?.name, nextPageToken);
}
```

Trace searches also support feedback, expectations, issue IDs, and span attributes. Conditions on spans apply to the same span. For example, `feedback.quality >= 0.8 AND span.type = 'RETRIEVER'` finds traces with a qualifying score and a retriever span. Use ``span.attributes.`region` = 'eu'`` to match a span attribute by name.

Select a logged model for a single async workflow. Traces and metrics created inside the callback inherit its model ID, and trace search can filter on that ID:

```ts
const { items: models } = await client.searchLoggedModels({ experimentIds: [experimentId] });
const model = models[0];
if (model !== undefined) {
  await client.withActiveModel({ modelId: model.info.model_id }, async () => {
    await client.withTrace(experimentId, { name: "assistant.predict" }, async (trace) => {
      trace.setAttribute("model.version", model.info.model_id);
      return await predict(input);
    });
  });

  const modelTraces = await client.searchTraces({
    experimentIds: [experimentId],
    modelId: model.info.model_id,
  });
}
```

`withActiveModel` accepts either a model ID or name from the client or fluent API. A missing name creates a READY external logged model under the selected experiment, `MLFLOW_EXPERIMENT_ID`, `MLFLOW_EXPERIMENT_NAME`, or the default experiment. Use `setActiveModel`, `getActiveModelId`, and `clearActiveModel` to manage an ID directly in the current async context.

Create causal links between spans in the TypeScript tracing API. Links accept an MLflow trace ID (`tr-` plus 32 hexadecimal characters) or a raw 32-character trace ID, a 16-character span ID, and optional relationship attributes:

```ts
const source = {
  traceId: "tr-0123456789abcdef0123456789abcdef",
  spanId: "0123456789abcdef",
};

await client.withTrace(experimentId, {
  name: "agent-follow-up",
  links: [{ ...source, attributes: { relationship: "triggered_by" } }],
}, async (trace) => {
  await trace.span("handle-message", { message: "Continue the task" }, async (span) => {
    span.addLink({ ...source, attributes: { relationship: "retried_from" } });
  });
});
```

The trace viewer shows links beside each span. Select a link to open its trace, or to scroll to the linked span when it belongs to the current trace.

Fetch just the trace metadata for a batch with `batchGetTraceInfos(traceIds, { experimentIds })`, or fetch complete traces with spans using `batchGetTraces(traceIds, { experimentIds })`. Single-trace reads can opt into partial span data with `getTrace(traceId, { allowPartial: true })`.

### Archive older trace spans

Trace archival moves finalized span payloads from the SQL store to filesystem, S3-compatible, Google Cloud Storage, or Azure Blob Storage. Trace metadata and API/UI reads remain available. Trace deletion removes archived span payloads before clearing trace metadata, keeping traces readable when storage cleanup needs a retry. Configure the server with a YAML file:

```yaml
trace_archival:
  enabled: true
  location: file:///var/lib/mlflow/trace-archive
  retention: 30d
  interval_seconds: 300
  max_traces_per_pass: 1000
  long_retention_allowlist:
    - "12345"
```

Start with `MLFLOW_TRACE_ARCHIVAL_CONFIG=/path/to/trace-archival.yaml npm start` or pass `--trace-archival-config /path/to/trace-archival.yaml` to the server command. Set `enabled: true` to turn on this opt-in server feature. The `location` can use a local `file://` URI, an `s3://`, `gs://`, or `wasbs://` URI; object storage uses the credentials configured for its provider.

When workspaces are enabled, set workspace defaults with `traceArchivalConfig`:

```ts
await client.createWorkspace({
  name: "research",
  traceArchivalConfig: {
    location: "s3://mlflow-trace-archive/research",
    retention: "14d",
  },
});
```

Experiment retention can tighten a workspace or server policy. Longer experiment retention is honored for IDs in `long_retention_allowlist`.

```ts
const experimentId = await client.createExperiment("support-bot", {
  traceArchivalRetention: "7d",
});

await client.requestTraceArchiveNow(experimentId, "1d");
await client.clearTraceArchiveNow(experimentId);
await client.setTraceArchivalRetention(experimentId, null);
```

An archive-now request is processed on the next scheduler pass. The browser UI shows effective experiment retention and provides the same retention and archive-now controls. The server reloads the YAML file periodically and applies valid updates while the server runs.

Compare two trace filters over the same experiment scope with normalized pointwise mutual information:

```ts
const correlation = await client.calculateTraceFilterCorrelation(
  [experimentId],
  "trace.status = 'ERROR'",
  "trace.execution_time_ms > 1000",
);
console.log(correlation.npmi, correlation.joint_count, correlation.total_count);
```

Aggregate trace latency by trace name, with average and 95th percentile values:

```ts
const latency = await client.queryTraceMetrics({
  experimentIds: [experimentId],
  viewType: "TRACES",
  metricName: "latency",
  aggregations: [
    { aggregation_type: "AVG" },
    { aggregation_type: "PERCENTILE", percentile_value: 95 },
  ],
  dimensions: ["trace_name"],
  filters: ["trace.status = 'OK'"],
});
console.log(latency.items[0]?.values);
```

Trace metric queries also cover span and assessment counts, span latency and costs, token usage, and assessment values. Numeric values, booleans, and yes/no feedback can be aggregated. Token and cost totals count the first value on each span branch, so parent rollups and their children are counted once. Add time buckets with `timeIntervalSeconds` and inclusive `startTimeMs` and `endTimeMs` bounds.

The server calculates span costs from model names, token usage, and the [MLflow model catalog](https://github.com/mlflow/mlflow/releases/tag/model-catalog%2Flatest). Supplied span costs take precedence. Set `MLFLOW_MODEL_CATALOG_URI` to an HTTP(S) or `file://` directory containing `<provider>.json` files to use a custom catalog. Set it to an empty string to use the bundled snapshot offline. `MLFLOW_MODEL_CATALOG_CACHE_TTL` controls caching in seconds and defaults to 86,400.

Trace filters support status, timestamps, execution time, trace names, user tags, metadata, and span names or types. Filter linked traces by run or prompt version with `run_id = 'run-id'` and `prompt = 'name/version'`.
Use `startTraceV2` and `endTraceV2` for the legacy metadata lifecycle, or `startTraceV3` to create a current-format trace record. Spans can arrive separately through OTLP exports.

Link related traces to a run or prompt versions for cross-entity discovery:

```ts
await client.linkTracesToRun([traceId], runId);
await client.linkPromptsToTrace(traceId, [{ name: "answer-prompt", version: 3 }]);
```

Add feedback or an expectation to a trace, and update its tags through the client:

```ts
const assessment = await client.createAssessment({
  trace_id: traceId,
  assessment_name: "helpful",
  source: { source_type: "HUMAN", source_id: "reviewer" },
  feedback: { value: true },
  rationale: "The response addressed the question.",
});

await client.updateAssessment(traceId, assessment.assessment_id, {
  feedback: { value: false },
  rationale: "The response missed a key detail.",
}, ["feedback", "rationale"]);
await client.setTraceTag(traceId, "review", "complete");
```

Assessment values follow MLflow's feedback and expectation value types. Expectations can also carry a serialized value with an explicit format. Assessments, overrides, tags, and trace deletions persist in the configured metadata backend. Delete traces by ID or by timestamp and a maximum count with `client.deleteTraces(experimentId, options)`.

### Saved custom trace views

Create named views from Trace details to reuse a layout for an experiment. Each experiment supports up to 50 saved views, stored with MLflow's versioned `mlflow.customView.view.v1.<id>` experiment tags. The editor accepts A2UI v0.9 JSON templates with Row, Column, Card, Text, Markdown, Icon, StatCard, KeyValueViewer, AssessmentCard, AssessmentBoard, TraceImage, TraceAudio, and feedback components.

Bind reusable trace data with `$source` markers. The built-in sources include trace status, latency, total tokens, assessments, and fields from a selected span. Span references can select the root span, a span name, or a span type and occurrence. Image and audio components render inline data, web media, and `mlflow-attachment://` references from the active trace. Feedback controls save HUMAN assessments and restore the trace's saved answers when the view opens.

The default template is a useful starting point for a custom view:

```json
[
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "main",
      "components": [
        { "id": "root", "component": "Column", "children": ["title", "latency"] },
        { "id": "title", "component": "Text", "text": "Trace summary", "variant": "h2" },
        { "id": "latency", "component": "StatCard", "label": "Latency", "value": { "$source": "metrics.latency" } }
      ]
    }
  }
]
```

## Connect MCP clients

Run MLflow's stdio MCP server to search and manage traces, scorer records, experiments, and runs:

```sh
mlflow mcp run
```

The server reads `MLFLOW_TRACKING_URI`, `MLFLOW_TRACKING_TOKEN`, `MLFLOW_TRACKING_USERNAME`, `MLFLOW_TRACKING_PASSWORD`, and `MLFLOW_WORKSPACE`. Set `MLFLOW_EXPERIMENT_ID` as the default experiment for tools that operate on one experiment. The default `MLFLOW_MCP_TOOLS=genai` exposes all four tool groups; set a comma-separated list such as `traces,experiments` to choose groups.

Add the command to an MCP client configuration and point it at your tracking server:

```json
{
  "mcpServers": {
    "mlflow": {
      "command": "node",
      "args": ["/path/to/mlflow-typescript/dist/cli.js", "mcp", "run"],
      "env": {
        "MLFLOW_TRACKING_URI": "http://127.0.0.1:5000",
        "MLFLOW_EXPERIMENT_ID": "1"
      }
    }
  }
}
```

Trace tools include field-selected search and retrieval, deletion by ID or time, tag updates, and feedback or expectation assessments. Scorer tools manage registered scorer definitions and versions. Experiment and run tools support search, retrieval, lifecycle updates, tags, metrics, and parameters.

## Scorer registry

Store versioned scorer definitions with an experiment and retrieve the latest or a specific version:

```ts
const scorer = await client.registerScorer(experimentId, "answer_quality", JSON.stringify({
  name: "answer_quality",
  instructions: "Assess whether the answer addresses the question.",
}));

const latest = await client.getScorer(experimentId, "answer_quality");
const history = await client.listScorerVersions(experimentId, "answer_quality");
const experimentScorers = await client.listScorers({ experimentId });

await client.deleteScorer(experimentId, "answer_quality", scorer.scorer_version);
```

## Online scoring

Configure sampling for a registered scorer with `upsertOnlineScoringConfig`. The optional trace filter uses the same syntax as trace search.

```ts
const scorer = await client.registerScorer(experimentId, "quality", JSON.stringify({ type: "quality" }));
await client.upsertOnlineScoringConfig(experimentId, "quality", 0.25, "tags.env = 'prod'");
const configs = await client.getOnlineScoringConfigs([scorer.scorer_id]);
```

To evaluate traces in the TypeScript server, provide a trusted scoring function for the same experiment and name:

```ts
const server = createMlflowServer({
  onlineScorers: [{
    experimentId,
    name: "quality",
    score: ({ trace, signal }) => {
      signal.throwIfAborted();
      return { value: Boolean(trace.trace_info.response), rationale: "Response presence" };
    },
  }],
  onlineScoringIntervalMs: 5000,
  onlineScoringCompletionBufferMs: 300_000,
});
await server.listen();
```

The worker samples new completed traces deterministically, uses the latest scorer version, and stores results as trace assessments. It retries failures up to three times and coordinates work across servers sharing a database. The completion buffer defaults to five minutes and can be set to zero for immediate scoring. Run-linked evaluation traces are excluded. Set the sample rate to zero to disable scoring. Workspace-specific functions can specify `workspace`. Use `runOnlineScoringOnce()` to process an eligible batch immediately.

Invoke a registered TypeScript scorer on selected traces with `invokeScorer`. Trace-level scoring supports configured TypeScript callbacks and Gateway instruction judges. The response contains jobs that can be polled with `getJob` or canceled with `cancelJob`.

```ts
const jobs = await client.invokeScorer({
  experimentId,
  serializedScorer: scorer.serialized_scorer,
  scorerName: scorer.scorer_name,
  scorerVersion: scorer.scorer_version,
  traceIds: [traceId],
  logAssessments: true,
});
const job = await client.getJob(jobs[0].job_id);
```

Instruction judges can also use a configured `gateway:/endpoint-name` model and the `inputs`, `outputs`, `trace`, and `expectations` template variables. Jobs persist their status and results in the metadata store. Interrupted jobs report `NEEDS_RECOVERY` and can be submitted again.

For a GenAI evaluation run, pass one or more serialized scorers and the original trace IDs.

```ts
const evaluation = await client.invokeGenaiEvaluation({
  experimentId,
  traceIds: [traceId],
  serializedScorers: [scorer.serialized_scorer],
  scorerVersions: [scorer.scorer_version],
});
const job = await client.getJob(evaluation.job_id);
const run = await client.getRun(evaluation.run_id);
```

The run links the selected traces, records assessments, and logs the scorer's configured aggregations. Supported aggregations include `mean`, `min`, `max`, `median`, `variance`, and `p90`. Individual scorer failures are recorded as assessments. Canceling the job marks the run as `KILLED`.

## GenAI evaluation

Evaluate a JSON dataset with TypeScript scorer functions. Each row becomes a trace linked to the evaluation run, expectations and scores are stored as trace assessments, and aggregate numeric scores are logged as run metrics:

```ts
const evaluation = await client.evaluate({
  experimentId,
  datasetName: "answer-quality-v1",
  data: [
    {
      inputs: { question: "What is 6 × 7?" },
      expectations: { answer: "42" },
      outputs: "42",
    },
  ],
  scorers: [
    {
      name: "answer_matches",
      score: ({ outputs, expectations }) => outputs === expectations?.answer,
    },
  ],
});

console.log(evaluation.metrics["evaluation.answer_matches.mean"]);
console.log(evaluation.rows[0]?.traceId);
```

Pass `predictFn(inputs, context)` to generate outputs during evaluation. When it is omitted, each row supplies its `outputs`. Scorers can return an MLflow assessment value directly or `{ value, rationale }`. Prediction and scorer errors are saved on the row trace so the evaluation report retains the full run. The JSON report is uploaded to `evaluation/results.json`.

Evaluate records directly from the dataset registry with `evaluateDataset`. It reads every page, uses the registered dataset digest, and links the evaluation result and each trace to the dataset record IDs:

```ts
const savedEvaluation = await client.evaluateDataset({
  experimentId,
  datasetId,
  scorers,
  predictFn,
});

console.log(savedEvaluation.datasetId, savedEvaluation.datasetDigest);
```

## Evaluation dataset registry

Keep evaluation records in a persistent dataset, then add or update rows by their inputs:

```ts
const dataset = await client.createDataset({
  name: "answer-quality-v1",
  experimentIds: [experimentId],
  tags: { owner: "ml-platform" },
});

const upsert = await client.upsertDatasetRecords(dataset.dataset_id, [
  {
    inputs: { question: "What is 6 × 7?" },
    expectations: { answer: "42" },
    tags: { source: "curated" },
  },
]);

const records = await client.getDatasetRecords(dataset.dataset_id, { maxResults: 100 });
const matches = await client.searchEvaluationDatasets({ experimentIds: [experimentId] });
console.log(upsert.insertedCount, records.items.length, matches.items.length);
```

Record writes merge expectations and tags for matching inputs. Dataset records, tags, schema, profile, digest, and experiment associations persist in the configured metadata backend. Use `addDatasetToExperiments` and `removeDatasetFromExperiments` to manage associations, and `deleteDatasetRecords` or `deleteDataset` to remove stored data. The browser view supports creating datasets, inspecting records and metadata, merging records, and removing records or datasets.

## Trace issue triage

Create an issue for a trace-quality finding, search an experiment's open issues, and record its resolution:

```ts
const issue = await client.createIssue({
  experimentId,
  name: "Unsupported answer",
  description: "The response includes a claim that is not supported by the retrieved context.",
  severity: "high",
  categories: ["correctness", "grounding"],
  createdBy: "reviewer@example.com",
});

const openIssues = await client.searchIssues({
  experimentId,
  statuses: ["pending"],
  categories: ["correctness"],
  includeTraceCount: true,
  includeTotalCount: true,
  maxResults: 100,
});

const resolved = await client.updateIssue(issue.issue_id, {
  status: "resolved",
  lastUpdatedBy: "reviewer@example.com",
  metadata: { resolution: "Added a retrieval citation check." },
});

console.log(openIssues.items.length, openIssues.totalCount, resolved.status);
```

Issue metadata updates merge by key, categories can be replaced or cleared, and searches support status, severity, category, name, and advanced filters.
Use the browser Issues view to review findings for the selected experiment, filter the list, and update issue details.

## Detect issues from traces

The server includes a deterministic trace-error detector by default. It groups findings by error type, span operation, and a fingerprint of the normalized error message. Set `issueDetector` when creating the server to provide a custom detector; the callback receives the requested model, a sample of experiment traces, up to 50 pending or rejected issue candidates, and an abort signal, and returns grouped findings that can refresh existing issues. The opt-in `createMlflowGatewayIssueDetector` helper uses the run's `model` value as a Gateway endpoint name, sends up to 100 trace summaries with span inputs and outputs omitted, and links only findings that reference traces and candidate issues from that run.
Detection concurrency defaults to two active jobs; set `issueDetectionConcurrency` to a value from 1 to 32 when creating the server.

```ts
import { createMlflowGatewayIssueDetector, createMlflowServer, MlflowClient } from "mlflow-typescript";

const client = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
const server = createMlflowServer({
  issueDetector: createMlflowGatewayIssueDetector({ client }),
});

await server.listen();

const run = await client.detectIssues({
  experimentId,
  model: "trace-issues",
  idempotencyToken: crypto.randomUUID(),
});

console.log(run.run_id, run.status);
```

Use `getIssueDetectionRun` to read progress and `cancelIssueDetectionRun` to stop an active job. Set `traceIds` to analyze a chosen set of traces, or pass `filterString` to select a sampled set from matching traces. Repeated requests with the same `idempotencyToken` return the original run.

For the MLflow UI invocation flow, use `invokeIssueDetection` with selected traces, categories, and either a Gateway endpoint or a provider and model. A saved provider secret can be selected by ID. OpenAI, Anthropic, and Gemini also support server environment credentials.

```ts
const detection = await client.invokeIssueDetection({
  experimentId,
  traceIds: [traceId],
  categories: ["latency"],
  provider: "openai",
  model: "gpt-4o-mini",
  secretId,
  instructions: "Review response times.",
});

const job = await client.getJob(detection.job_id);
```

The returned run records findings and trace links. Use `cancelJob` to stop the invocation. Active runs retain a renewable lease across server instances, and interrupted runs are marked failed after their lease expires.

Create persistent fixed-interval schedules to run the configured detector for an experiment. The first run starts after the selected interval; intervals range from one minute to one year. Schedules remain available after a server restart. After an outage spanning several intervals, the server runs one catch-up detection and skips the remaining missed intervals. For Gateway-backed detection, set the schedule's `model` to the Gateway endpoint name.

```ts
const schedule = await client.createIssueDetectionSchedule({
  experimentId,
  model: "trace-issues",
  filterString: "status = 'ERROR'",
  intervalSeconds: 60 * 60,
});

const schedules = await client.listIssueDetectionSchedules(experimentId);
await client.updateIssueDetectionSchedule(schedule.schedule_id, { enabled: false });
await client.updateIssueDetectionSchedule(schedule.schedule_id, { enabled: true, intervalSeconds: 30 * 60 });
await client.deleteIssueDetectionSchedule(schedule.schedule_id);
```

The Issues view provides schedule creation, pause and resume, and deletion controls. REST clients can manage schedules at `/api/3.0/mlflow/issues/detection-schedules`.

MLflow’s Issues tab can also save recurring schedules as experiment tags. The server reads hourly, daily, and weekly schedules, including local fire times, time zones, trace filters, model selections, and detection priorities. Successful runs advance the experiment’s trace checkpoint.

```ts
await client.setExperimentTag(experimentId, "mlflow.issueDetection.schedule", JSON.stringify({
  version: 1,
  cadence: "daily",
  timezone: "UTC",
  fireTime: "09:00",
  weekday: 0,
  paused: false,
  model: { endpointName: "trace-issues" },
}));
const nextFireTimeMs = await client.syncIssueDetectionScheduleState(experimentId);
```

Direct model selections use `{ provider, model, secretId }`. By default, a schedule uses the server’s configured detector, or the default OpenAI model when the built-in detector is selected. The sync endpoint is also available at `/ajax-api/3.0/mlflow/issues/schedule/state`.

Authenticated installations retain the schedule editor’s authorization and recheck it before provider calls. Saving a schedule or syncing an imported schedule records the current editor’s access. Schedule state and checkpoints are maintained by the server.

## Label schemas

Create experiment-scoped feedback and expectation questions for trace review:

```ts
const schema = await client.createLabelSchema({
  experimentId,
  name: "Answer correctness",
  type: "FEEDBACK",
  input: { pass_fail: { positive_label: "Correct", negative_label: "Incorrect" } },
  instruction: "Check whether the answer is supported by the supplied context.",
  enableComment: true,
});

const schemas = await client.listLabelSchemas(experimentId, { maxResults: 100 });
const byName = await client.getLabelSchemaByName(experimentId, schema.name);
const renamed = await client.updateLabelSchema(schema.schema_id, { name: "Answer accuracy" });

console.log(schemas.items.length, byName.schema_id, renamed.name);
```

Schemas also support categorical, numeric, and text inputs. Their type and input control remain stable while names, instructions, comment settings, and input options can be updated.

## Trace review queues

Group experiment traces into a review queue, assign reviewers, and track shared progress:

```ts
const queue = await client.createReviewQueue({
  experimentId,
  name: "Answer quality",
  queueType: "CUSTOM",
  users: ["reviewer@example.com"],
  schemaIds: [schema.schema_id],
});

await client.addItemsToReviewQueue(queue.queue_id, { itemIds: [traceId] });
const pending = await client.listReviewQueueItems(queue.queue_id, { status: "PENDING" });
const completed = await client.setReviewQueueItemStatus(queue.queue_id, traceId, {
  status: "COMPLETE",
  completedBy: "reviewer@example.com",
});

console.log(pending.items.length, completed.status);
```

User queues provide a personal worklist for one reviewer. Custom queues support shared reviewer groups and a selected set of label schemas. Queue membership and review status persist alongside the experiment's traces.

Open **Reviews** in the browser to create personal or team queues, add recent experiment traces, page through queue items, record schema-based answers as trace assessments, and complete, decline, or reopen reviews.

## Prompt registry

Register and load versioned text or chat prompts, then fill `{{variable}}` placeholders from application code:

```ts
const firstVersion = await client.registerPrompt(
  "support-answer",
  "Answer the question using the supplied context.\n\nContext: {{context}}\nQuestion: {{question}}",
  {
    commitMessage: "Initial support prompt",
    tags: { team: "support" },
    modelConfig: { model_name: "example-model", temperature: 0.2 },
  },
);

await client.setPromptAlias("support-answer", "production", firstVersion.version);
const prompt = await client.loadPrompt("prompts:/support-answer@production");
const rendered = prompt.format({ context: "MLflow tracks experiments.", question: "What does it track?" });
```

Prompt versions are numbered and retained with their commit message, tags, response format, and model configuration. Aliases can move between versions; `latest` resolves to the newest version. Chat templates use the same registration method with a message array, and `toSingleBraceFormat()` converts template variables for frameworks that use `{variable}` syntax. The client caches versioned prompts indefinitely by default and refreshes alias-based prompts every 60 seconds; set `cacheTtlSeconds` on `loadPrompt` to control this behavior.

The browser Prompt Registry view supports creating text and chat versions, browsing version history, and assigning aliases.

## Optimize prompts

Connect a TypeScript optimizer when creating the server. The optimizer receives the resolved source prompt, its registered evaluation dataset, a paged record reader, an abort signal, and a progress reporter. It returns the improved template and optional evaluation scores; the server registers the result as a new prompt version and logs scorer results on the optimization run.

```ts
import { createMlflowServer, type MlflowPromptOptimizer } from "mlflow-typescript";

const promptOptimizer: MlflowPromptOptimizer = async (context) => {
  const optimizerConfig = JSON.parse(context.job.config.optimizer_config_json);
  const result = await yourOptimizer.optimize({
    prompt: context.sourcePrompt.template,
    listDatasetRecords: context.listDatasetRecords,
    config: optimizerConfig,
    signal: context.signal,
  });
  await context.reportProgress({ phase: "publishing", completed: 1, total: 1, unit: "prompt" });
  return {
    template: result.template,
    initialEvalScores: result.initialScores,
    finalEvalScores: result.finalScores,
  };
};

const server = createMlflowServer({ promptOptimizer });
```

For a standalone server process, load the adapter module from the command line or the `MLFLOW_PROMPT_OPTIMIZER_MODULE` environment variable. The module can export the optimizer as its default export or as `promptOptimizer`:

```sh
mlflow server --prompt-optimizer-module ./optimizer.mjs
```

Set `MLFLOW_PROMPT_OPTIMIZATION_CONCURRENCY` or `--prompt-optimization-concurrency` to bound parallel jobs.

Submit and monitor a job through the typed client:

```ts
const job = await client.createPromptOptimizationJob({
  experimentId,
  sourcePromptUri: "prompts:/support@production",
  config: {
    optimizer_type: "OPTIMIZER_TYPE_GEPA",
    dataset_id: evaluationDataset.dataset_id,
    scorers: ["answer_quality"],
    optimizer_config_json: JSON.stringify({ reflection_model: "openai:/gpt-4o-mini" }),
  },
});

let current = job;
while (current.state.status === "JOB_STATUS_PENDING" || current.state.status === "JOB_STATUS_IN_PROGRESS") {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  current = await client.getPromptOptimizationJob(job.job_id);
}
console.log(current.optimized_prompt_uri);
```

Jobs persist their status and progress, support cancellation, and recover pending work after a server restart. Server info reports whether a prompt optimizer is configured.

## MCP server registry

Create a versioned MCP server entry, activate a release, and publish a connection endpoint for clients:

```ts
const server = await client.createMcpServer("com.example/search");
const version = await client.createMcpServerVersion({
  name: server.name,
  version: "1.0.0",
  title: "Search tools",
  remotes: [{ type: "streamable-http", url: "https://search.example.com/mcp" }],
}, {
  status: "active",
  tools: [{ name: "search", description: "Search the document collection" }],
});

await client.setMcpServerAlias(server.name, "production", version.version);
const endpoint = await client.createMcpAccessEndpoint(server.name, {
  serverAlias: "production",
  url: "https://search.example.com/mcp",
  transportType: "streamable-http",
});
```

The typed client also supports filtered and paginated searches, version transitions, tags, aliases, and endpoint updates.

## Manual tracing

Wrap an operation in a trace and add nested spans around retrieval, model calls, or tool execution. Each span records its inputs, outputs, attributes, and error status; the trace can be linked to an existing run:

```ts
const answer = await client.withTrace(
  experimentId,
  { name: "answer-question", inputs: { question }, runId },
  async (trace) => {
    const context = await trace.span("retrieve-context", { question }, () => searchDocuments(question));
    return trace.span("generate-answer", { question, context }, () => generateAnswer(question, context));
  },
);
```

Trace export preserves the operation result by default. Set `failOnExportError: true` to make an export failure throw after the operation completes.

Calls through a `tracedOpenAI` or `tracedAnthropic` client inside the same `MlflowClient.withTrace` workflow are recorded as nested LLM spans. A callback that returns a stream keeps the trace open until the stream finishes or is canceled, so the final trace includes the complete model call.

## OpenAI tracing

Wrap an OpenAI SDK client to capture Chat Completions, legacy Completions, Responses, Embeddings, and Decisions calls in MLflow traces. Chat Completions and Responses support `create()`, `parse()`, and `stream()`, including their final-result helpers. The adapter uses the application's installed OpenAI client. The SDK is included as a development dependency for integration tests:

```ts
import { OpenAI } from "openai";
import { MlflowClient } from "mlflow-typescript";

const mlflow = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
const openai = mlflow.tracedOpenAI(new OpenAI(), { experimentId: "1" });

const response = await openai.chat.completions.create({
  model: process.env.OPENAI_MODEL!,
  messages: [{ role: "user", content: "What does MLflow track?" }],
});
```

The adapter records request and response content, model names, token usage and calls that raise errors. It captures async events as you consume the stream and exports the trace when iteration finishes or you cancel. Set `maxStreamEvents` to adjust the default limit of 10,000 events.

Set `captureInputs: false` or `captureOutputs: false` to omit content from traces while keeping token usage, including cached tokens, available for cost reporting. Successful OpenAI results take priority over trace export errors by default. Set `failOnExportError: true` to surface an export error to the caller in that case.

The standalone helper is also exported for applications that prefer functional composition:

```ts
import { tracedOpenAI } from "mlflow-typescript";

const openai = tracedOpenAI(new OpenAI(), mlflow, { experimentId: "1" });
```

Both SDK adapters preserve `withResponse()`, `asResponse()`, and the usual promise methods. Use `withResponse()` to trace parsed data alongside response headers. Reading the raw response with `asResponse()` records the HTTP status and leaves the response body available to the caller.

## Anthropic tracing

Wrap an Anthropic SDK client to record Messages API requests, model and token usage, failures, and streamed output in MLflow:

```ts
import Anthropic from "@anthropic-ai/sdk";
import { MlflowClient } from "mlflow-typescript";

const mlflow = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
const anthropic = mlflow.tracedAnthropic(new Anthropic(), { experimentId: "1" });

const response = await anthropic.messages.create({
  model: process.env.ANTHROPIC_MODEL!,
  max_tokens: 1024,
  messages: [{ role: "user", content: "What does MLflow track?" }],
});
```

Streaming remains available through both `messages.create({ stream: true })` and `messages.stream()`. The trace is exported when iteration finishes, the consumer cancels, or `finalMessage()` resolves. Stream event capture is capped at 10,000 events by default; `maxStreamEvents`, `captureInputs`, `captureOutputs`, and `failOnExportError` control capture and export behavior. Usage includes cache reads and writes, with the one-hour cache tier recorded when the response provides it.

## Model registry

```ts
const model = await client.createRegisteredModel("forecast-model", {
  description: "Daily demand forecast",
});

const version = await client.createModelVersion(model.name, "runs:/<run-id>/model", {
  runId,
  description: "First trained version",
});

await client.setRegisteredModelAlias(model.name, "champion", version.version);
const promoted = await client.copyModelVersion(`models:/${model.name}@champion`, "forecast-production");
```

`copyModelVersion(sourceModelUri, destinationName)` promotes a selected version into a new registered model version and carries over its source lineage, description, tags, and model ID. Source URIs can select a version, alias, stage, or latest version; the destination registered model is created when needed. Retrieve or remove an alias with `getModelVersionByAlias(name, alias)` and `deleteRegisteredModelAlias(name, alias)`.

Use `registerModel(modelUri, name, options?)` to create a registered-model version from a run URI, logged-model URI, registered-model version or alias, local model directory, or direct cloud artifact URI. The destination registered model is created if needed. A local model directory is uploaded as a logged model so the registered version is available to the configured tracking server.

The same helper is available as `registerModel(...)` from the fluent API and as `client.registerModel(...)` on `MlflowClient`.

```ts
const version = await client.registerModel(`runs:/${runId}/model`, "forecast-model", {
  description: "Validated demand forecast",
  tags: { framework: "typescript", stage: "candidate" },
});
```

Download registered model-version artifacts through the model-version route, with the server retaining model-version READ authorization for streamed and signed downloads:

```ts
const bytes = await client.downloadModelVersionArtifact(model.name, version.version, "MLmodel");
await client.downloadModelVersionArtifactToFile(model.name, version.version, "model.pkl", "./model.pkl");
const signedBytes = await client.downloadModelVersionArtifactPresigned(model.name, version.version, "MLmodel");
```

## Webhooks

Subscribe to model registry and prompt registry changes, test a receiver, and manage webhook status from the typed client:

```ts
const webhook = await client.createWebhook({
  name: "registry-events",
  url: "https://hooks.example.com/mlflow",
  events: ["registered_model.created", "model_version.created", "prompt_version.created"],
  secret: process.env.MLFLOW_WEBHOOK_SECRET,
});

const result = await client.testWebhook(webhook.webhook_id);
console.log(result.success);
```

Webhook requests use the MLflow event envelope and `X-MLflow-Delivery-Id`, `X-MLflow-Timestamp`, and `X-MLflow-Signature` headers. Registry and prompt lifecycle deliveries run asynchronously with bounded concurrency and retries. The server encrypts webhook secrets with a persistent local key; SQLite stores it beside the database, while PostgreSQL uses `./mlflow-webhook-key` by default. Set `MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY` to use a deployment-managed key across restarts. Publicly routable receiver addresses are validated and pinned for delivery. Applications with trusted internal receivers can set `allowPrivateWebhookTargets: true` in `createMlflowServer` or `MLFLOW_WEBHOOK_ALLOW_PRIVATE_IPS=true` for the server command.

## Client authentication and options

```ts
const client = new MlflowClient({
  trackingUri: process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000",
  timeoutMs: 30_000,
  ...(process.env.MLFLOW_TRACKING_TOKEN === undefined
    ? {}
    : { token: process.env.MLFLOW_TRACKING_TOKEN }),
});
```

For HTTP Basic authentication, pass both `username` and `password`. Set `workspace` to send the `X-MLFLOW-WORKSPACE` header. A custom `fetchImpl` supports application-specific request handling.

## Error handling

HTTP errors are reported as `MlflowError` instances with the response status, MLflow error code, endpoint, and response body when available:

```ts
import { MlflowError } from "mlflow-typescript";

try {
  await client.getExperiment("missing-id");
} catch (error) {
  if (error instanceof MlflowError) {
    console.error(error.status, error.errorCode, error.message);
  }
}
```

## Development

```sh
npm install
npm run build
npm run typecheck
npm test
```

The integration suite starts an isolated SQLite tracking server and exercises the
TypeScript client, REST endpoints, artifacts, tracing, and run lifecycle.

To include interoperability checks with the official Python client, install the
reference version in a Python virtual environment and point the suite at its
interpreter.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install 'mlflow-skinny==3.18.1'
MLFLOW_REFERENCE_PYTHON="$PWD/.venv/bin/python" npm test
```

The Python checks cover tracking, artifact transfers, the model registry, and
run restoration. The reference version is pinned so compatibility checks stay
reproducible.

For a comparison with the Python SQLite store, install its database dependencies
and enable the additional checks.

```sh
.venv/bin/python -m pip install sqlalchemy alembic
MLFLOW_REFERENCE_PYTHON="$PWD/.venv/bin/python" MLFLOW_REFERENCE_STORE=1 npm test
```

To exercise the TypeScript client against an isolated MLflow HTTP server, install
the server dependencies and enable the HTTP check.

```sh
.venv/bin/python -m pip install flask flask-cors aiohttp numpy sqlalchemy alembic
MLFLOW_REFERENCE_PYTHON="$PWD/.venv/bin/python" MLFLOW_REFERENCE_HTTP=1 npm test
```

To exercise the Python model-serving runtime, install the full reference package
and its serving dependencies, then enable the model check.

```sh
.venv/bin/python -m pip install 'mlflow==3.18.1' fastapi uvicorn
MLFLOW_REFERENCE_PYTHON="$PWD/.venv/bin/python" MLFLOW_REFERENCE_MODEL=1 npm test
```

The database suite can also exercise live PostgreSQL, MySQL, and SQL Server
instances. Set `MLFLOW_TEST_POSTGRES_URI`, `MLFLOW_TEST_MYSQL_URI`, or
`MLFLOW_TEST_MSSQL_URI` to the corresponding connection URI before running
`npm test`. Use disposable databases because the checks create test records.

## API references

- [MLflow REST API](https://mlflow.org/docs/latest/api_reference/rest-api.html)
- [MLflow self-hosting architecture](https://mlflow.org/docs/latest/self-hosting/architecture/overview)
- [OpenTelemetry Protocol](https://opentelemetry.io/docs/specs/otlp/)

## License

Apache-2.0. See [LICENSE](../LICENSE).
