import socket

import uvicorn
from mlflow.server.fastapi_app import app
from mlflow.server.handlers import initialize_backend_stores


initialize_backend_stores()
sock = socket.socket()
sock.bind(("127.0.0.1", 0))
sock.listen(128)
print(f"REFERENCE_URI=http://127.0.0.1:{sock.getsockname()[1]}", flush=True)
uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="off")).run(sockets=[sock])
