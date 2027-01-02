# MLflow TypeScript - Track ML experiments and manage a model registry

Track experiments and register models from Node.js. Connect the TypeScript client to your MLflow installation or start the included tracking server. In the web UI, you can compare training runs and inspect traces.

Node.js 22.15+ · [`mlflow-typescript` on npm](https://www.npmjs.com/package/mlflow-typescript) · [Quick start](#quick-start) · [Install from source](#install-from-source) · [CLI](#command-line) · [Features](https://github.com/Lakehouse-Typescript/mlflow-typescript/blob/main/FEATURES.md) · [Guide](https://github.com/Lakehouse-Typescript/mlflow-typescript/blob/main/docs/guide.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

## Quick start

Start a tracking server and verify that its health endpoint returns `OK`. Choose a directory where you want to keep your experiments.

```sh
npm install --global mlflow-typescript
mlflow server
```

Open the [tracking UI](http://127.0.0.1:5000). To check the server from a second terminal, run `curl http://127.0.0.1:5000/health`. You should see `OK`.

The server saves metadata in `./mlflow.db` and artifacts in `./mlflow-artifacts` by default. To use port 5050, start it with `mlflow server --port 5050`.

<a id="client-only"></a>

## Connect the TypeScript client

Install the client in your project with `npm install mlflow-typescript`. With the server listening on port 5000, save this as `info.mjs` and run `node info.mjs` to print the server details.

```ts
import { MlflowClient } from "mlflow-typescript/client";

const client = new MlflowClient({ trackingUri: "http://127.0.0.1:5000" });
console.log(await client.getServerInfo());
```

## Optional integrations

Choose [storage and image drivers](docs/tracking.md#optional-integrations) for Azure, Google Cloud Storage, MySQL, SQL Server or image logging.

## List a bounded directory

Set `maxItems` on `iterateArtifacts` to cap the number of entries. [Control page size and timeouts](docs/tracking.md#list-a-bounded-directory) or follow the [tracking guide](docs/guide.md).

## Command line

Run `mlflow --help` to see available options. Run `mlflow --version` to check the installed version.

With the tracking server running, use `mlflow doctor` to check the client settings and server connection. The [delivery model example](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs/blob/main/docs/guides/feature-serving.md) records the training snapshot and serves two models through one registry alias.

## Install from source

### Run the local CLI

After `npm install` and `npm run build` in the repository root, use these commands to see the options and version for `mlflow`.

```sh
npm run --silent cli -- --help
npm run --silent cli -- --version
```

### Test the npm archive

Pack the checkout and install the archive in a temporary project. The final command prints the version of `mlflow` from that project.

```sh
npm install
app=$(mktemp -d)
npm pack --silent --pack-destination "$app"
npm --prefix "$app" install "$app"/*.tgz
"$app/node_modules/.bin/mlflow" --version
```
