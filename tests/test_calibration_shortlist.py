import csv
import importlib.util
import sys
from pathlib import Path

import numpy as np
import pandas as pd

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "calibration_shortlist.py"
sys.path.insert(0, str(SCRIPT.parent))
SPEC = importlib.util.spec_from_file_location("calibration_shortlist", SCRIPT)
shortlist = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = shortlist
SPEC.loader.exec_module(shortlist)

REPORT_FIELDS = ["inn", "name", "city", "year", "revenue_rub", "address", "report_url"]


def write_csv(path: Path, fields: list[str], rows: list[dict[str, str]]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def test_shortlist_keeps_candidate_in_revenue_range(tmp_path: Path) -> None:
    write_csv(
        tmp_path / "candidates.csv",
        ["city", "name"],
        [{"city": "Москва", "name": "ООО «Зерно»"}, {"city": "Тула", "name": "ООО «Большая чашка»"}],
    )
    reports = [
        {"inn": "1", "name": "ООО «Зерно»", "city": "Москва", "year": "2025", "revenue_rub": "9000000"},
        {
            "inn": "2",
            "name": "ООО «Большая чашка»",
            "city": "Тула",
            "year": "2025",
            "revenue_rub": "90000000",
        },
        {"inn": "3", "name": "ООО «Не в списке»", "city": "Москва", "year": "2025", "revenue_rub": "9000000"},
    ]
    write_csv(
        tmp_path / "gir_bo_coffee.csv",
        REPORT_FIELDS,
        [
            row | {"address": "г. Москва, ул. Тестовая, д. 1", "report_url": "https://example.org"}
            for row in reports
        ],
    )
    organizations = shortlist.load_organizations(tmp_path)
    assert [reports[0]["inn"] for reports in organizations] == ["1"]
    assert organizations[0][0]["city"] == "moscow"


def test_build_row_counts_catalog_matches_and_ranks_single_match_first() -> None:
    points = pd.DataFrame(
        {
            "source": ["osm", "osm", "osm"],
            "poi_id": ["1", "2", "3"],
            "name": ["Зерно", "Кофейня", "Кофейня"],
            "brand": [None, None, None],
            "lat": [55.75, 55.76, 55.77],
            "lon": [37.61, 37.62, 37.63],
        }
    )
    points["name_key"] = points.name.map(shortlist.normalized_name)
    points["brand_key"] = points.brand.map(shortlist.normalized_name)
    addresses = pd.DataFrame({"address": ["Тестовая улица, 1"], "lat": [55.75], "lon": [37.61], "h3": ["x"]})
    catalog = shortlist.CityCatalog(points, addresses, addresses[["lat", "lon"]].to_numpy(dtype=float), {})
    report = {
        "inn": "1",
        "name": "ООО «Зерно»",
        "city": "moscow",
        "year": "2025",
        "revenue_rub": "9000000",
        "address": "г. Москва, ул. Тестовая, д. 1",
        "report_url": "https://example.org",
    }
    unique = shortlist.build_row([report], catalog)
    generic = shortlist.build_row([report | {"inn": "2", "name": "ООО «Кофейня»"}], catalog)
    assert unique["catalog_matches"] == 1
    assert unique["catalog_addresses"] == "Тестовая улица, 1"
    assert generic["catalog_matches"] == 2
    assert sorted([generic, unique], key=shortlist.rank)[0]["inn"] == "1"
    assert np.isclose(shortlist.distances_from((55.75, 37.61), catalog.coordinates)[0], 0.0)
