"""Refresh Gateway authentication metadata from an installed MLflow reference."""

import json
import os
from pathlib import Path

os.environ.pop("MLFLOW_GATEWAY_ALLOWED_PROVIDERS", None)

from mlflow.utils.providers import (
    _CORE_PROVIDER_ENV_VARS,
    _PROVIDER_AUTH_MODES,
    get_provider_config_response,
    provider_credential_env_vars,
)

providers = sorted(_PROVIDER_AUTH_MODES)
config = {
    "auth_modes": {name: get_provider_config_response(name) for name in providers},
    "credential_env_vars": {
        name: provider_credential_env_vars(name) for name in sorted(_CORE_PROVIDER_ENV_VARS)
    },
}
destination = Path(__file__).resolve().parent.parent / "data" / "gateway-provider-config.json"
destination.write_text(json.dumps(config, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
