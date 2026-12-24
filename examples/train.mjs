import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MlflowClient, MlflowError } from "../dist/index.js";

const trackingUri = process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
const experimentName = process.env.MLFLOW_EXPERIMENT_NAME ?? "typescript-linear-regression";
const client = new MlflowClient({ trackingUri });

let experimentId;
try {
  experimentId = await client.createExperiment(experimentName);
} catch (error) {
  if (!(error instanceof MlflowError) || error.errorCode !== "RESOURCE_ALREADY_EXISTS") throw error;
  experimentId = (await client.getExperimentByName(experimentName)).experiment_id;
}

const examples = Array.from({ length: 32 }, (_, index) => {
  const x = (index - 15.5) / 4;
  return { x, y: 3.25 * x - 1.4 + Math.sin(index * 0.9) * 0.18 };
});
const learningRate = 0.05;
const epochs = 60;
let slope = 0;
let intercept = 0;

const modelDirectory = await mkdtemp(join(tmpdir(), "mlflow-ts-linear-model-"));
try {
  await writeFile(join(modelDirectory, "MLmodel"), "flavors:\n  typescript:\n    entry_point: model.mjs\n");
  await writeFile(join(modelDirectory, "model.mjs"), [
    'import { readFile } from "node:fs/promises";',
    'import { join } from "node:path";',
    "",
    "export async function loadModel({ modelDirectory }) {",
    '  const weights = JSON.parse(await readFile(join(modelDirectory, "model.json"), "utf8"));',
    "  return {",
    "    predict(inputs) {",
    "      return inputs.map((row) => weights.slope * Number(row[0]) + weights.intercept);",
    "    },",
    "  };",
    "}",
    "",
  ].join("\n"));

  const result = await client.withRun(experimentId, async (run) => {
    const runId = run.info.run_id;
    await client.logParam(runId, "algorithm", "batch-gradient-descent-linear-regression");
    await client.logParam(runId, "learning_rate", learningRate);
    await client.logParam(runId, "epochs", epochs);
    await client.logParam(runId, "training_examples", examples.length);
    await client.setTag(runId, "dataset", "synthetic-linear-regression");

    for (let epoch = 0; epoch < epochs; epoch += 1) {
      let slopeGradient = 0;
      let interceptGradient = 0;
      let squaredError = 0;

      for (const example of examples) {
        const error = slope * example.x + intercept - example.y;
        slopeGradient += error * example.x;
        interceptGradient += error;
        squaredError += error ** 2;
      }

      const meanSquaredError = squaredError / examples.length;
      await client.logMetric(runId, "mean_squared_error", meanSquaredError, { step: epoch });
      slope -= (2 * slopeGradient / examples.length) * learningRate;
      intercept -= (2 * interceptGradient / examples.length) * learningRate;
    }

    const absoluteError = examples.reduce(
      (sum, example) => sum + Math.abs(slope * example.x + intercept - example.y),
      0,
    );
    const meanAbsoluteError = absoluteError / examples.length;
    await client.logMetric(runId, "mean_absolute_error", meanAbsoluteError, { step: epochs });
    await writeFile(join(modelDirectory, "model.json"), JSON.stringify({ slope, intercept }, null, 2));
    await writeFile(
      join(modelDirectory, "evaluation.json"),
      JSON.stringify({ mean_absolute_error: meanAbsoluteError, training_examples: examples.length }, null, 2),
    );
    await client.uploadArtifact(runId, "evaluation.json", await readFile(join(modelDirectory, "evaluation.json")), "application/json");

    const model = await client.logTypeScriptModel(experimentId, {
      modelDirectory,
      name: "linear-regression",
      sourceRunId: runId,
    });

    return { runId, modelId: model.info.model_id, modelUri: `models:/${model.info.model_id}`, slope, intercept, meanAbsoluteError };
  }, { runName: "linear-regression-training" });

  console.log(JSON.stringify({ trackingUri, experimentId, ...result }, null, 2));
} finally {
  await rm(modelDirectory, { recursive: true, force: true });
}
