@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv" (
  python -m venv .venv
)

call .venv\Scripts\activate.bat
pip install --quiet -r requirements.txt
python run.py
