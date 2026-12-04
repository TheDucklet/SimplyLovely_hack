import subprocess
import sys

import pytest

MODULES = [
    "geostart.economics.engine",
    "geostart.economics.grid",
    "geostart.economics.service",
    "geostart.model",
    "geostart.api.main",
]


@pytest.mark.parametrize("module", MODULES)
def test_module_imports_first_without_cycle(module: str) -> None:
    result = subprocess.run([sys.executable, "-c", f"import {module}"], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
