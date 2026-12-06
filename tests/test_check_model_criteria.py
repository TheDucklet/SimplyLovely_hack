import importlib.util
from pathlib import Path

import pandas as pd
import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_model_criteria.py"
SPEC = importlib.util.spec_from_file_location("check_model_criteria", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
CRITERIA = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CRITERIA)


def test_auc_uses_archive_revenue_for_both_groups() -> None:
    before = pd.DataFrame({"revenue_p50": [10, 30, 20]}, index=["a", "b", "c"])
    points = pd.DataFrame({"poi_id": ["1", "2"], "h3": ["a", "b"], "niche": "coffee"})
    result = CRITERIA.auc_pair("moscow", "coffee", before, before * 10, points, points.iloc[::-1])
    assert result["auc_before"] == result["auc_after"] == 0.5
    assert result["passed"]


@pytest.mark.parametrize(("changed", "passes"), [(2, True), (3, False)])
def test_auc_acceptance_uses_allowed_drop(changed: int, passes: bool) -> None:
    control_count = 500
    cells = [f"control-{number}" for number in range(control_count)]
    before = pd.DataFrame({"revenue_p50": [2] + [1] * control_count}, index=["point", *cells])
    after = before.copy()
    after.loc[cells[:changed], "revenue_p50"] = 3
    points = pd.DataFrame({"poi_id": range(control_count), "h3": "point", "niche": "coffee"})
    result = CRITERIA.auc_pair("moscow", "coffee", before, after, points, points)
    assert result["passed"] is passes
    assert not result["strict_passed"]
