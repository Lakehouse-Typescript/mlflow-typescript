import type { MlflowClient } from "./client.js";
import { MlflowError } from "./errors.js";
import type { Experiment, MlflowPrompt } from "./types.js";

const demoExperimentName = "MLflow TypeScript Demo";
const demoPromptName = "mlflow-typescript-demo-support-answer";
const demoDatasetName = "mlflow-typescript-demo-customer-support";
const demoMarkerKey = "mlflow.demo";
const demoSeedVersionKey = "mlflow.demo.seed-version";
const demoMarkerValue = "true";
const demoSeedVersion = "1";

interface DemoInteraction {
  question: string;
  expectedAnswer: string;
  answer: string;
  quality: number;
  latencyMs: number;
}

const interactions: DemoInteraction[] = [
  {
    question: "How can I reset my password?",
    expectedAnswer: "Open account settings, choose Security, then select Reset password.",
    answer: "Open account settings, choose Security, then select Reset password. We will email you a secure link.",
    quality: 0.96,
    latencyMs: 640,
  },
  {
    question: "When will my order arrive?",
    expectedAnswer: "Your order status and estimated delivery date are available in Orders.",
    answer: "You can check the latest status and estimated delivery date in the Orders section of your account.",
    quality: 0.91,
    latencyMs: 710,
  },
  {
    question: "Can I change the delivery address after checkout?",
    expectedAnswer: "Contact support as soon as possible; address changes depend on fulfillment status.",
    answer: "Contact support as soon as possible. We can update the address while the order is still being prepared.",
    quality: 0.88,
    latencyMs: 820,
  },
];

const runVariants = [
  { name: "baseline", model: "support-assistant-v1", quality: 0.72, latencyMs: 1120 },
  { name: "retrieval-enhanced", model: "support-assistant-v2", quality: 0.85, latencyMs: 860 },
  { name: "prompt-refined", model: "support-assistant-v3", quality: 0.93, latencyMs: 690 },
];

export interface SeedMlflowDemoOptions {
  refresh?: boolean;
}

export interface SeedMlflowDemoResult {
  experimentId: string;
  runIds: string[];
  traceIds: string[];
  datasetId: string;
  promptVersion: number;
  seeded: boolean;
}

export async function seedMlflowDemo(
  client: MlflowClient,
  options: SeedMlflowDemoOptions = {},
): Promise<SeedMlflowDemoResult> {
  const experiment = await getOrCreateDemoExperiment(client);
  const experimentId = experiment.experiment_id;
  const existingSeedVersion = experiment.tags?.find((tag) => tag.key === demoSeedVersionKey)?.value;

  if (options.refresh === true || existingSeedVersion !== demoSeedVersion) {
    await clearDemoData(client, experimentId);
    const prompt = await client.registerPrompt(
      demoPromptName,
      [
        { role: "system", content: "You are a concise customer support assistant. Use the supplied help-center context and give clear next steps." },
        { role: "user", content: "{{question}}" },
      ],
      {
        description: "A deterministic example prompt for the MLflow TypeScript demo.",
        commitMessage: "Seed the MLflow TypeScript demo",
        tags: { [demoMarkerKey]: demoMarkerValue },
        modelConfig: { temperature: 0, max_tokens: 160 },
      },
    );

    const dataset = await client.createDataset({
      name: demoDatasetName,
      experimentIds: [experimentId],
      tags: { [demoMarkerKey]: demoMarkerValue },
      sourceType: "CODE",
      source: "mlflow-typescript-demo",
      createdBy: "mlflow-typescript-demo",
    });
    await client.upsertDatasetRecords(
      dataset.dataset_id,
      interactions.map((interaction, index) => ({
        inputs: { question: interaction.question },
        expectations: { answer: interaction.expectedAnswer },
        tags: { example: String(index + 1), [demoMarkerKey]: demoMarkerValue },
      })),
      "mlflow-typescript-demo",
    );

    const runIds: string[] = [];
    const traceIds: string[] = [];
    for (let index = 0; index < runVariants.length; index += 1) {
      const variant = runVariants[index]!;
      const interaction = interactions[index]!;
      const runId = await client.withRun(
        experimentId,
        async (run) => {
          await client.logParam(run.info.run_id, "model", variant.model);
          await client.logParam(run.info.run_id, "prompt_version", prompt.version);
          await client.logParam(run.info.run_id, "evaluation_examples", interactions.length);
          await client.logMetric(run.info.run_id, "answer_quality", variant.quality, { step: 1 });
          await client.logMetric(run.info.run_id, "latency_ms", variant.latencyMs, { step: 1 });
          await client.logMetric(run.info.run_id, "answer_quality", variant.quality + 0.02, { step: 2 });
          await client.logMetric(run.info.run_id, "latency_ms", Math.max(350, variant.latencyMs - 70), { step: 2 });
          return run.info.run_id;
        },
        {
          runName: `support-answer-${variant.name}`,
          tags: [
            { key: demoMarkerKey, value: demoMarkerValue },
            { key: "demo.variant", value: variant.name },
          ],
        },
      );
      runIds.push(runId);

      let traceId = "";
      await client.withTrace(
        experimentId,
        {
          name: "customer_support_answer",
          inputs: { question: interaction.question },
          runId,
          spanType: "CHAIN",
          tags: {
            [demoMarkerKey]: demoMarkerValue,
            "demo.variant": variant.name,
          },
        },
        async (context) => {
          traceId = context.traceId;
          const knowledge = await context.span(
            "retrieve_help_article",
            { query: interaction.question },
            async (span) => {
              span.setAttribute("retrieval.top_k", 3);
              return {
                article: "Account and order help",
                excerpt: interaction.expectedAnswer,
                similarity: 0.92 - index * 0.03,
              };
            },
            { type: "RETRIEVER" },
          );
          const answer = await context.span(
            "generate_support_answer",
            { question: interaction.question, context: knowledge.excerpt },
            async (span) => {
              span.setAttribute("model", variant.model);
              return interaction.answer;
            },
            { type: "LLM" },
          );
          return { answer };
        },
      );
      traceIds.push(traceId);
      await client.linkPromptsToTrace(traceId, [{ name: demoPromptName, version: prompt.version }]);
      await client.createAssessment({
        trace_id: traceId,
        assessment_name: "answer_quality",
        source: { source_type: "CODE", source_id: "mlflow-typescript-demo" },
        feedback: { value: interaction.quality },
        rationale: "A deterministic quality score included with the sample trace.",
        metadata: { [demoMarkerKey]: demoMarkerValue },
      });
    }

    await client.setExperimentTag(experimentId, demoSeedVersionKey, demoSeedVersion);
    return {
      experimentId,
      runIds,
      traceIds,
      datasetId: dataset.dataset_id,
      promptVersion: prompt.version,
      seeded: true,
    };
  }

  return await readExistingDemo(client, experimentId);
}

async function getOrCreateDemoExperiment(client: MlflowClient): Promise<Experiment> {
  let experiment: Experiment;
  try {
    experiment = await client.getExperimentByName(demoExperimentName);
  } catch (error) {
    if (!(error instanceof MlflowError) || error.errorCode !== "RESOURCE_DOES_NOT_EXIST") throw error;
    let experimentId: string;
    try {
      experimentId = await client.createExperiment(demoExperimentName, {
        tags: [{ key: demoMarkerKey, value: demoMarkerValue }],
      });
    } catch (createError) {
      if (!(createError instanceof MlflowError) || createError.errorCode !== "RESOURCE_ALREADY_EXISTS") throw createError;
      experiment = await client.getExperimentByName(demoExperimentName);
      assertDemoExperiment(experiment);
      return experiment;
    }
    experiment = await client.getExperiment(experimentId);
  }
  assertDemoExperiment(experiment);
  return experiment;
}

function assertDemoExperiment(experiment: Experiment): void {
  if (!experiment.tags?.some((tag) => tag.key === demoMarkerKey && tag.value === demoMarkerValue)) {
    throw new Error(`Experiment '${demoExperimentName}' already exists and is not managed by the MLflow demo.`);
  }
}

async function clearDemoData(client: MlflowClient, experimentId: string): Promise<void> {
  const runs = await collectPages((pageToken) => client.searchRuns({
    experimentIds: [experimentId],
    filter: `tags.${demoMarkerKey} = '${demoMarkerValue}'`,
    maxResults: 1000,
    ...(pageToken === undefined ? {} : { pageToken }),
  }));
  for (const run of runs) await client.deleteRun(run.info.run_id);

  const traces = await collectPages((pageToken) => client.searchTraces({
    experimentIds: [experimentId],
    filter: `tags.${demoMarkerKey} = '${demoMarkerValue}'`,
    maxResults: 1000,
    includeSpans: false,
    ...(pageToken === undefined ? {} : { pageToken }),
  }));
  if (traces.length > 0) {
    await client.deleteTraces(experimentId, { requestIds: traces.map((trace) => trace.trace_info.trace_id) });
  }

  const datasets = await collectPages((pageToken) => client.searchEvaluationDatasets({
    experimentIds: [experimentId],
    maxResults: 1000,
    ...(pageToken === undefined ? {} : { pageToken }),
  }));
  for (const dataset of datasets) {
    if (dataset.tags[demoMarkerKey] === demoMarkerValue) await client.deleteDataset(dataset.dataset_id);
  }

  const prompt = await getDemoPrompt(client);
  if (prompt !== undefined) await client.deletePrompt(prompt.name);
}

async function readExistingDemo(client: MlflowClient, experimentId: string): Promise<SeedMlflowDemoResult> {
  const [runs, traces, datasets, prompt] = await Promise.all([
    collectPages((pageToken) => client.searchRuns({
      experimentIds: [experimentId],
      filter: `tags.${demoMarkerKey} = '${demoMarkerValue}'`,
      maxResults: 1000,
      ...(pageToken === undefined ? {} : { pageToken }),
    })),
    collectPages((pageToken) => client.searchTraces({
      experimentIds: [experimentId],
      filter: `tags.${demoMarkerKey} = '${demoMarkerValue}'`,
      maxResults: 1000,
      includeSpans: false,
      ...(pageToken === undefined ? {} : { pageToken }),
    })),
    collectPages((pageToken) => client.searchEvaluationDatasets({
      experimentIds: [experimentId],
      maxResults: 1000,
      ...(pageToken === undefined ? {} : { pageToken }),
    })),
    getDemoPrompt(client),
  ]);
  const dataset = datasets.find((item) => item.tags[demoMarkerKey] === demoMarkerValue);
  const promptVersion = prompt === undefined ? 0 : prompt.latest_version ?? 0;
  return {
    experimentId,
    runIds: runs.map((run) => run.info.run_id),
    traceIds: traces.map((trace) => trace.trace_info.trace_id),
    datasetId: dataset?.dataset_id ?? "",
    promptVersion,
    seeded: false,
  };
}

async function getDemoPrompt(client: MlflowClient): Promise<MlflowPrompt | undefined> {
  try {
    const prompt = await client.getPrompt(demoPromptName);
    return prompt.tags[demoMarkerKey] === demoMarkerValue ? prompt : undefined;
  } catch (error) {
    if (error instanceof MlflowError && error.errorCode === "RESOURCE_DOES_NOT_EXIST") return undefined;
    throw error;
  }
}

async function collectPages<T>(fetchPage: (pageToken?: string) => Promise<{
  items: T[];
  nextPageToken?: string;
}>): Promise<T[]> {
  const items: T[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  while (true) {
    const page = await fetchPage(pageToken);
    items.push(...page.items);
    const nextPageToken = page.nextPageToken;
    if (nextPageToken === undefined || nextPageToken.length === 0) return items;
    if (seenPageTokens.has(nextPageToken)) throw new Error("The MLflow demo data search returned a repeated page token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  }
}

