import sys

import mlflow.pyfunc
from mlflow.models import ModelSignature
from mlflow.types import ParamSchema, ParamSpec


class EchoModel(mlflow.pyfunc.PythonModel):
    def predict(self, context, model_input, params=None):
        return {"kind": type(model_input).__name__, "params": params}


mlflow.pyfunc.save_model(
    path=sys.argv[1],
    python_model=EchoModel(),
    signature=ModelSignature(params=ParamSchema([ParamSpec("temperature", "double", 0.5)])),
    pip_requirements=["mlflow==3.18.1"],
)
