import numpy as np
import pytest

from geostart.economics.grid import grid_finance
from geostart.economics.service import calculate
from geostart.schemas_v2 import EconomicsRequest

CONTROL = [
    ("moscow", "coffee", 1_335_095),
    ("moscow", "coffee", 650_000),
    ("moscow", "bakery", 900_000),
    ("saint_petersburg", "grocery", 1_800_000),
    ("tula", "beauty_salon", 450_000),
    ("yekaterinburg", "fast_food", 1_200_000),
    ("moscow", "coffee", 1_000_000),
    ("novosibirsk", "pickup_point", 200_000),
    ("yaroslavl", "flowers", 500_000),
]


@pytest.mark.parametrize(("city", "niche", "revenue"), CONTROL)
def test_map_cell_and_finance_model_agree(city: str, niche: str, revenue: float) -> None:
    request = EconomicsRequest.model_validate(
        {
            "city": city,
            "niche": niche,
            "demand": {
                "source": "revenue",
                "revenue_month": {"p10": revenue * 0.7, "p50": revenue, "p90": revenue * 1.3},
            },
            "horizon_months": 36,
        }
    )
    model = calculate(request)
    cell = grid_finance(city, niche, model.inputs.revenue_steady[:, None], np.array([model.rent_rate]))
    assert str(cell.regimes[0]) == model.settings.regime.value
    assert float(np.median(cell.profits[:, 0])) == pytest.approx(
        float(np.median(model.metrics.steady["profit"])), abs=1.0
    )
