"""Build the React frontend for the combined Vercel FastAPI deployment."""

import os
import shutil
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "UI" / "frontend"
STATIC = ROOT / "static"


def main() -> None:
    environment = os.environ.copy()
    environment.pop("VITE_API_URL", None)
    npm = "npm.cmd" if os.name == "nt" else "npm"
    subprocess.run((npm, "ci"), cwd=FRONTEND, env=environment, check=True)
    subprocess.run(
        (npm, "run", "build", "--", "--base", "/"),
        cwd=FRONTEND,
        env=environment,
        check=True,
    )
    if STATIC.exists():
        shutil.rmtree(STATIC)
    shutil.copytree(FRONTEND / "dist", STATIC)


if __name__ == "__main__":
    main()
