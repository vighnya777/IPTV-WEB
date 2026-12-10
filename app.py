"""IPTVMine Pro Web — WSGI entrypoint (used by Gunicorn & run.py)."""

from backend import create_app

app = create_app()

if __name__ == "__main__":
    import os

    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=False, threaded=True)
