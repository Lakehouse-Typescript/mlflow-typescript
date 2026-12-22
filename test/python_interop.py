import os
from pathlib import Path
from tempfile import TemporaryDirectory

import mlflow
from mlflow import MlflowClient
from mlflow.entities import Metric, Param, RunTag



client = MlflowClient()
experiment_id = client.create_experiment("python interoperability")
run = client.create_run(experiment_id, tags={"team": "research"}, run_name="reference")
run_id = run.info.run_id
client.log_batch(
    run_id,
    metrics=[Metric("loss", 0.4, 100, 1), Metric("loss", 0.2, 200, 2)],
    params=[Param("learning_rate", "0.1")],
    tags=[RunTag("state", "ready")],
)
assert client.get_run(run_id).data.metrics["loss"] == 0.2
assert len(client.get_metric_history(run_id, "loss")) == 2
assert len(client.search_runs([experiment_id], "metrics.loss < 0.3 AND tags.state = 'ready'")) == 1

client.log_text(run_id, "hello", "reports/result.txt")
assert [item.path for item in client.list_artifacts(run_id, "reports")] == ["reports/result.txt"]
with TemporaryDirectory() as directory:
    path = client.download_artifacts(run_id, "reports/result.txt", directory)
    assert Path(path).read_text() == "hello"

with TemporaryDirectory() as directory:
    source = Path(directory) / "multipart.txt"
    source.write_text("multipart artifact content")
    os.environ["MLFLOW_ENABLE_PROXY_MULTIPART_UPLOAD"] = "true"
    os.environ["MLFLOW_MULTIPART_UPLOAD_MINIMUM_FILE_SIZE"] = "1"
    os.environ["MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE"] = "4"
    try:
        client.log_artifact(run_id, str(source), "reports")
    finally:
        del os.environ["MLFLOW_ENABLE_PROXY_MULTIPART_UPLOAD"]
        del os.environ["MLFLOW_MULTIPART_UPLOAD_MINIMUM_FILE_SIZE"]
        del os.environ["MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE"]
    downloaded = client.download_artifacts(run_id, "reports/multipart.txt", directory)
    assert Path(downloaded).read_text() == "multipart artifact content"

client.log_text(run_id, "model metadata", "model/MLmodel")
registered = client.create_registered_model("reference-model", tags={"team": "research"})
version = client.create_model_version(
    registered.name, f"runs:/{run_id}/model", run_id=run_id, description="first version"
)
client.set_registered_model_alias(registered.name, "champion", version.version)
assert client.get_model_version_by_alias(registered.name, "champion").version == version.version
assert len(client.search_model_versions("name = 'reference-model'")) == 1
with TemporaryDirectory() as directory:
    path = client.download_artifacts(run_id, "model/MLmodel", directory)
    assert Path(path).read_text() == "model metadata"

client.set_terminated(run_id)
assert client.get_run(run_id).info.status == "FINISHED"
client.delete_run(run_id)
assert client.get_run(run_id).info.lifecycle_stage == "deleted"
client.restore_run(run_id)
assert client.get_run(run_id).info.lifecycle_stage == "active"

mlflow.set_experiment(experiment_id=experiment_id)
typescript_trace = client.get_trace(os.environ["MLFLOW_TS_TRACE_ID"], display=False)
assert sorted(span.name for span in typescript_trace.data.spans) == ["typescript child", "typescript root"]
typescript_spans = {span.name: span for span in typescript_trace.data.spans}
assert typescript_spans["typescript child"].parent_id == typescript_spans["typescript root"].span_id
assert typescript_spans["typescript root"].trace_id == os.environ["MLFLOW_TS_TRACE_ID"]
with mlflow.start_run(run_name="fluent parent") as parent:
    mlflow.log_param("seed", 42)
    mlflow.log_metric("loss", 0.3, step=2)
    mlflow.set_tag("stage", "training")
    mlflow.log_text("fluent content", "fluent.txt")
    with mlflow.start_run(nested=True, run_name="fluent child") as child:
        mlflow.log_metric("accuracy", 0.9)
    assert mlflow.active_run().info.run_id == parent.info.run_id
parent_run = client.get_run(parent.info.run_id)
child_run = client.get_run(child.info.run_id)
assert parent_run.info.status == "FINISHED"
assert parent_run.data.params["seed"] == "42"
assert parent_run.data.metrics["loss"] == 0.3
assert child_run.data.tags["mlflow.parentRunId"] == parent.info.run_id

with mlflow.start_span(name="request", span_type="CHAIN", run_id=run_id) as root:
    root.set_inputs({"question": "hello"})
    with mlflow.start_span(name="answer", span_type="LLM") as child:
        child.set_outputs({"text": "world"})
    root.set_outputs({"answer": "world"})
    trace_id = root.trace_id
mlflow.flush_trace_async_logging()
trace = client.get_trace(trace_id, display=False)
assert sorted(span.name for span in trace.data.spans) == ["answer", "request"]
assert trace.info.trace_id == trace_id
assert trace.info.trace_metadata.get("mlflow.sourceRun") == run_id
matches = [item for item in client.search_traces([experiment_id]) if item.info.trace_id == trace_id]
assert len(matches) == 1
assert sorted(span.name for span in matches[0].data.spans) == ["answer", "request"]
assert trace_id in [
    item.info.trace_id for item in client.search_traces(locations=[experiment_id], run_id=run_id)
]

os.environ["MLFLOW_ENABLE_PROXY_MULTIPART_UPLOAD"] = "true"
os.environ["MLFLOW_MULTIPART_UPLOAD_MINIMUM_FILE_SIZE"] = "1"
os.environ["MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE"] = "4096"
try:
    with mlflow.start_span(name="multipart trace") as span:
        span.set_outputs({"result": "saved"})
        multipart_trace_id = span.trace_id
    mlflow.flush_trace_async_logging()
finally:
    del os.environ["MLFLOW_ENABLE_PROXY_MULTIPART_UPLOAD"]
    del os.environ["MLFLOW_MULTIPART_UPLOAD_MINIMUM_FILE_SIZE"]
    del os.environ["MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE"]
assert client.get_trace(multipart_trace_id, display=False).data.spans[0].name == "multipart trace"
print(f"RUN_ID={run_id}")
print(f"TRACE_ID={trace_id}")
