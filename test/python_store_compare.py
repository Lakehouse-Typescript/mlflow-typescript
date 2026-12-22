import os
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from urllib.request import urlopen

from mlflow import MlflowClient
from mlflow.entities import Metric, Param, RunTag
from mlflow.exceptions import MlflowException


with TemporaryDirectory() as directory:
    reference = MlflowClient(tracking_uri=f"sqlite:///{Path(directory) / 'reference.db'}")
    server = MlflowClient(tracking_uri=os.environ["MLFLOW_TRACKING_URI"])
    experiments = []

    for client in (reference, server):
        experiment_id = client.create_experiment("store comparison")
        experiments.append(experiment_id)
        for name, value in (("alpha", 0.5), ("beta", 0.2), ("gamma", 0.8)):
            run = client.create_run(experiment_id, run_name=name, start_time=1000)
            metric = Metric("loss", value, 100, 0)
            client.log_batch(
                run.info.run_id,
                metrics=[metric, metric, Metric("loss", value + 1, 90, 1)],
                params=[Param("seed", "42")],
                tags=[RunTag("env", "dev")],
            )
            client.log_metric(run.info.run_id, "loss", value, timestamp=100, step=0)

    for filter_string in (
        "",
        "metrics.loss < 1",
        "metrics.loss >= 1.3",
        "params.seed = '42'",
        "tags.env = 'dev'",
        "attributes.run_name = 'alpha'",
        "attributes.status = 'RUNNING'",
        "tags.missing IS NULL",
    ):
        results = []
        for client, experiment_id in zip((reference, server), experiments):
            runs = client.search_runs(
                [experiment_id], filter_string=filter_string, order_by=["attributes.run_name ASC"]
            )
            results.append(
                [
                    (
                        run.info.run_name,
                        run.data.metrics,
                        sorted(
                            (metric.value, metric.timestamp, metric.step)
                            for metric in client.get_metric_history(run.info.run_id, "loss")
                        ),
                    )
                    for run in runs
                ]
            )
        assert results[0] == results[1], (filter_string, results)

    registry_results = []
    for client, experiment_id in zip((reference, server), experiments):
        run = client.create_run(experiment_id, run_name="model run")
        name = "comparison model"
        client.create_registered_model(name, tags={"team": "research"})
        for description in ("first", "second"):
            client.create_model_version(
                name,
                f"runs:/{run.info.run_id}/model",
                run_id=run.info.run_id,
                description=description,
                tags={"revision": description},
            )
        client.set_registered_model_alias(name, "champion", "2")
        client.transition_model_version_stage(name, "1", "Staging")
        alias = client.get_model_version_by_alias(name, "champion")
        versions = client.search_model_versions(f"name = '{name}'")
        registry_results.append(
            (
                str(alias.version),
                sorted(
                    (str(version.version), version.current_stage, version.status, version.description, version.tags)
                    for version in versions
                ),
            )
        )
    assert registry_results[0] == registry_results[1], registry_results

    lifecycle_results = []
    for client in (reference, server):
        name = "comparison model"
        first = client.get_model_version(name, "1")
        client.transition_model_version_stage(name, "2", "staging", archive_existing_versions=True)
        assert client.get_model_version(name, "1").current_stage == "Archived"
        assert client.get_model_version(name, "2").current_stage == "Staging"
        assert [str(v.version) for v in client.get_latest_versions(name, ["sTaGiNg"])] == ["2"]
        for stage, archive in (("unknown", False), ("Archived", True)):
            try:
                client.transition_model_version_stage(name, "2", stage, archive_existing_versions=archive)
            except MlflowException:
                pass
            else:
                raise AssertionError(f"Expected an invalid transition for {stage}")
        client.delete_model_version(name, "2")
        for operation in (
            lambda: client.get_model_version(name, "2"),
            lambda: client.get_model_version_by_alias(name, "champion"),
        ):
            try:
                operation()
            except MlflowException:
                pass
            else:
                raise AssertionError("Deleted version or alias remained visible")
        client.delete_registered_model_alias(name, "champion")
        client.delete_registered_model_tag(name, "missing")
        client.delete_model_version_tag(name, "1", "missing")
        new_version = client.create_model_version(name, first.source, run_id=first.run_id)
        lifecycle_results.append((
            str(new_version.version),
            sorted(str(v.version) for v in client.search_model_versions(f"name = '{name}'")),
            str(client.get_model_version_by_alias(name, "latest").version),
        ))
        client.delete_registered_model(name)
        client.create_registered_model(name)
        assert str(client.create_model_version(name, first.source, run_id=first.run_id).version) == "1"
        copied = client.copy_model_version(f"models:/{name}/1", "copied comparison model")
        assert copied.source == f"models:/{name}/1"
        assert client.get_model_version_download_uri(copied.name, copied.version) == first.source
        unlinked = client.create_model_version("copied comparison model", first.source)
        assert unlinked.run_id is None
        assert client.get_model_version_download_uri(unlinked.name, unlinked.version) == first.source
    assert lifecycle_results[0] == lifecycle_results[1], lifecycle_results

    for client, experiment_id in zip((reference, server), experiments):
        store = client._tracking_client.store
        scorer = store.register_scorer(experiment_id, "online comparison", "{}")
        config = store.upsert_online_scoring_config(experiment_id, "online comparison", 0)
        assert config.scorer_id == scorer.scorer_id
        assert store.get_online_scoring_configs([scorer.scorer_id])[0].to_dict() == config.to_dict()
        updated = store.upsert_online_scoring_config(experiment_id, "online comparison", 0, "tags.env = 'dev'")
        assert updated.online_scoring_config_id != config.online_scoring_config_id
        assert store.get_online_scoring_configs([scorer.scorer_id])[0].filter_string == "tags.env = 'dev'"
        try:
            store.upsert_online_scoring_config(experiment_id, "online comparison", 2)
        except MlflowException:
            pass
        else:
            raise AssertionError("Expected invalid online sampling rate")

    search_experiments = []
    for client in (reference, server):
        experiment_id = client.create_experiment("search matrix")
        search_experiments.append(experiment_id)
        for name, value, color in (
            ("alpha", -1, "Blue"),
            ("beta", 0, "blue"),
            ("gamma", 2, "red"),
            ("delta", None, None),
        ):
            run = client.create_run(experiment_id, run_name=name, start_time=1000)
            if value is not None:
                client.log_metric(run.info.run_id, "score", value, timestamp=100)
            if color is not None:
                client.log_param(run.info.run_id, "group", color)
                client.set_tag(run.info.run_id, "color", color)

    for filter_string in (
        "metrics.score != 0",
        "metrics.score = -1",
        "metrics.score > -0.5",
        "metrics.score >= 1e-3",
        "params.group LIKE 'B%'",
        "params.group ILIKE 'b%'",
        "tags.color = 'Blue'",
        "tags.color IS NULL",
        "params.group IS NOT NULL",
        "attributes.run_name LIKE 'a%'",
    ):
        results = [
            [
                run.info.run_name
                for run in client.search_runs(
                    [experiment_id], filter_string=filter_string, order_by=["attributes.run_name ASC"]
                )
            ]
            for client, experiment_id in zip((reference, server), search_experiments)
        ]
        assert results[0] == results[1], (filter_string, results)

    for order in (
        "metrics.score ASC",
        "metrics.score DESC",
        "params.group ASC",
        "params.group DESC",
        "tags.color ASC",
        "tags.color DESC",
    ):
        results = [
            [
                run.info.run_name
                for run in client.search_runs(
                    [experiment_id], order_by=[order, "attributes.run_name ASC"]
                )
            ]
            for client, experiment_id in zip((reference, server), search_experiments)
        ]
        assert results[0] == results[1], (order, results)

    interval_runs = []
    for client in (reference, server):
        experiment_id = client.create_experiment("metric interval comparison")
        run_ids = []
        for size, shared_step in ((6, False), (8, True)):
            run_id = client.create_run(experiment_id).info.run_id
            run_ids.append(run_id)
            client.log_batch(run_id, metrics=[
                Metric("loss", value, 100, 0 if shared_step else value)
                for value in range(size)
            ])
        interval_runs.append(run_ids)

    for limit, start, end in ((1, None, None), (4, None, None), (10, None, None), (4, 2, 4)):
        expected = reference._tracking_client.store.get_metric_history_bulk_interval(
            interval_runs[0], "loss", limit, start, end
        )
        query = {"run_ids": interval_runs[1], "metric_key": "loss", "max_results": limit}
        if start is not None:
            query.update(start_step=start, end_step=end)
        with urlopen(
            f"{os.environ['MLFLOW_TRACKING_URI']}/ajax-api/2.0/mlflow/metrics/get-history-bulk-interval?"
            + urlencode(query, doseq=True)
        ) as response:
            actual = json.load(response)["metrics"]
        expected_rows = [(interval_runs[0].index(m.run_id), m.value, m.timestamp, m.step) for m in expected]
        actual_rows = [(interval_runs[1].index(m["run_id"]), m["value"], m["timestamp"], m["step"]) for m in actual]
        assert expected_rows == actual_rows, (limit, start, end, expected_rows, actual_rows)
