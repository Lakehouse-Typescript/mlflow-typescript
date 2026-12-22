# Model prices

`model-prices.json` contains token prices extracted from the [MLflow model catalog](https://github.com/mlflow/mlflow/releases/tag/model-catalog%2Flatest). Each model lists input, output, cache read, cache write, and one-hour cache write prices in USD per million tokens. A `null` entry uses the input rate for cache pricing or zero for an absent output rate.

Refresh the snapshot with `node scripts/update-model-prices.mjs`. To build from downloaded provider files, pass their directory as the first argument. The script prints the snapshot's SHA-256 digest.

The included snapshot contains 122 providers and 5,756 priced models. Its SHA-256 digest is `5e804f1b27ef381ec3dd55b51992bf22872f6568d4381d4bba24e34a3877378f`.

`gateway-model-catalog.json` includes model capabilities and context limits from the same MLflow catalog. Refresh it with `node scripts/update-gateway-catalog.mjs /path/to/catalog-files`. `gateway-provider-config.json` contains authentication form metadata and environment variable names. Refresh it with `python scripts/update-gateway-provider-config.py` in an environment with the corresponding MLflow version installed.

## GraphQL and demo data

`mlflow-graphql-schema.graphql` is the GraphQL schema exported from MLflow 3.18.1. `mlflow-demo.json` contains the reference prompt versions and custom view template used by the demo endpoints. The source data is distributed under the Apache License 2.0. See `NOTICE` for attribution.
