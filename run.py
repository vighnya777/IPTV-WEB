"""Local development / self-host runner for IPTVMine Pro (Python Flask)."""

import os
from app import app


def main() -> None:
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "25081"))
    debug = os.environ.get("FLASK_DEBUG", "0") == "1"
    print(f"IPTVMine Pro (Python Flask) running at http://{host}:{port}")
    app.run(host=host, port=port, debug=debug, threaded=True)


if __name__ == "__main__":
    main()
