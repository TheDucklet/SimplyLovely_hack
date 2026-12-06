import argparse
import csv
import os
import re
from collections.abc import Iterator, Mapping
from math import isclose
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from typing import Any
from zipfile import ZipFile

import h3
import numpy as np
import pandas as pd
import yaml
from fastapi.testclient import TestClient

from geostart import settings
from geostart.config import load_cities, load_niches
from geostart.model.data import competitors_for_niche, load_demand_inputs
from geostart.model.demand import (
    DEFAULT_SEED,
    demand_ranges,
    preparation_distance,
    prepare_model,
    sample_parameters,
)
from geostart.model.validation import leave_one_out_potentials, validation_metrics
from geostart.release.manifest import file_hash, read_manifest
from geostart.release.package import verify
from geostart.research import city_parameters

MAX_LOSS_SHARE = 0.90
BENCHMARK_DELTA = 0.25
PROFIT_DELTA = 0.01
CONTROL_AREA_M2 = 60
CONTROL_RENT_RUB_M2_MONTH = 1500
CONTROL_YEAR = 2027
CONTROL_MONTH = 1
BEFORE_RELEASE = "2026-12-03"
AFTER_RELEASE = "2026-12-06"
NEAR_ZERO_RUB = 1.0
AUC_CHECK_TOLERANCE = 1e-12
CONTROL_POINTS = (
    ("moscow", "coffee", "Тверская улица, 7"),
    ("moscow", "pickup_point", "Тверская улица, 7"),
    ("tula", "coffee", "Советская улица, 1"),
    ("tula", "pickup_point", "Советская улица, 1"),
    ("moscow", "pickup_point", "Профсоюзная улица, 100"),
    ("moscow", "coffee", "Тверская застава, 4"),
)
PARAMETER_VALUES = {"value", "p10", "p50", "p90"}


def open_release(archive: Path, destination: Path, release_day: str) -> dict:
    digest = file_hash(archive)
    checksum = archive.with_suffix(archive.suffix + ".sha256")
    if checksum.is_file():
        expected = checksum.read_text(encoding="utf-8-sig").split()[0].lower()
        if digest != expected:
            raise ValueError(f"Контрольная сумма архива расходится с {checksum}")
    with ZipFile(archive) as bundle:
        names = bundle.namelist()
        for name in names:
            path = PurePosixPath(name)
            if not name.startswith("data/") or ".." in path.parts or re.search(r"[\\:]", name):
                raise ValueError(f"Путь вне каталога данных в архиве {archive.name}: {name}")
        if len(set(names)) != len(names):
            raise ValueError(f"Повторяющиеся пути в архиве {archive.name}")
        bundle.extractall(destination.parent)
    manifest = read_manifest(destination / "manifest.json")
    if not manifest["version"].startswith(f"{release_day}."):
        raise ValueError(f"Ожидается архив за {release_day}, получен {manifest['version']}")
    if not {f"data/{name}" for name in manifest["files"]}.issubset(names):
        raise ValueError(f"Манифест содержит пути вне файлов архива {archive.name}")
    if problems := verify(destination):
        raise ValueError("\n".join(problems))
    print(f"{manifest['version']}: {len(manifest['files'])} файлов сверено, SHA-256 {digest}", flush=True)
    return {"version": manifest["version"], "sha256": digest, "external_verified": checksum.is_file()}


def write_rows(path: Path, rows: list[dict], columns: tuple[str, ...] = ()) -> None:
    fields = columns or tuple(rows[0])
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def load_yaml(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def archived_scores(data: Path, label: str, features: pd.DataFrame) -> pd.DataFrame:
    path = data / "scores" / f"{label}.parquet"
    scores = pd.read_parquet(path).set_index("h3")
    index = pd.Index(features["h3"])
    if (
        index.has_duplicates
        or scores.index.has_duplicates
        or len(scores) != len(index)
        or not index.isin(scores.index).all()
    ):
        raise ValueError(f"Не совпадают ячейки витрины и расчёта в {path}")
    scores = scores.loc[index]
    for column in ("profit_p50", "revenue_p50"):
        if not np.isfinite(scores[column]).all():
            raise ValueError(f"Неконечные значения {column} в {path}")
    return scores


def distribution(
    city: str, niche: str, scores: pd.DataFrame, competitors: pd.DataFrame, parameters: dict
) -> dict:
    occupied = competitors.loc[competitors.niche.eq(niche), "h3"].unique()
    observed = scores.loc[scores.index.isin(occupied), "revenue_p50"]
    losses = scores["profit_p50"].lt(0)
    no_payback = scores["payback_months_p50"].isna()
    reference = parameters.get("benchmarks", {}).get("revenue_rub_month")
    model_median = float(observed.median()) if len(observed) else None
    benchmark = float(reference["p50"]) if reference else None
    delta = (model_median - benchmark) / benchmark if benchmark and model_median is not None else None
    benchmark_passed = None if delta is None else abs(delta) <= BENCHMARK_DELTA
    if benchmark is None:
        benchmark_status = "нет ориентира"
    elif benchmark_passed is None:
        benchmark_status = "не проверено"
    else:
        benchmark_status = "в пределах ±25%" if benchmark_passed else "вне пределов ±25%"
    return {
        "city": city,
        "niche": niche,
        "cells": len(scores),
        "loss_cells": int(losses.sum()),
        "loss_share": float(losses.mean()),
        "loss_passed": float(losses.mean()) <= MAX_LOSS_SHARE,
        "no_payback_cells": int(no_payback.sum()),
        "no_payback_share": float(no_payback.mean()),
        "occupied_cells": len(observed),
        "revenue_p50": model_median,
        "benchmark_p50": benchmark,
        "benchmark_source": reference.get("source") if reference else None,
        "deviation_share": delta,
        "benchmark_passed": benchmark_passed,
        "benchmark_status": benchmark_status,
    }


def pairwise_auc(
    scores: pd.DataFrame, competitors: pd.DataFrame, niche: str, values: np.ndarray, seed: int
) -> float:
    occupied = competitors.loc[competitors.niche.eq(niche), "h3"]
    available = np.flatnonzero(~scores.index.isin(occupied))
    choices = np.random.default_rng(seed).choice(available, min(len(values), len(available)), replace=False)
    controls = np.sort(scores.revenue_p50.to_numpy()[choices])
    less = np.searchsorted(controls, values, side="left")
    less_or_equal = np.searchsorted(controls, values, side="right")
    return float((less + less_or_equal).mean() / (2 * len(controls)))


def auc_pair(city: str, niche: str, before: tuple, after: tuple, parameters: dict) -> dict:
    label = f"{city}_{niche}"
    effective = demand_ranges(niche, parameters["demand"])
    samples = sample_parameters(niche, effective)
    distance = preparation_distance(
        pd.DataFrame([{name: bounds["p90"] for name, bounds in effective.items()}])
    )
    seed = DEFAULT_SEED + sum(map(ord, label))
    first_features, first_competitors, first_scores = before
    last_features, last_competitors, last_scores = after

    def potentials(features: pd.DataFrame, competitors: pd.DataFrame) -> np.ndarray:
        model = prepare_model(features, competitors, niche, distance)
        return leave_one_out_potentials(model, competitors, samples)

    first_points = potentials(first_features, first_competitors)
    same_catalog = first_features.equals(last_features) and first_competitors.equals(last_competitors)
    last_points = first_points if same_catalog else potentials(last_features, last_competitors)
    first, _ = validation_metrics(
        first_features, first_competitors, niche, first_scores.revenue_p50.to_numpy(), first_points, seed
    )
    last, _ = validation_metrics(
        last_features, last_competitors, niche, last_scores.revenue_p50.to_numpy(), last_points, seed
    )
    first_check = pairwise_auc(first_scores, first_competitors, niche, first_points, seed)
    last_check = pairwise_auc(last_scores, last_competitors, niche, last_points, seed)
    check_error = max(abs(first["roc_auc"] - first_check), abs(last["roc_auc"] - last_check))
    if not isclose(check_error, 0.0, abs_tol=AUC_CHECK_TOLERANCE):
        raise ValueError(f"Повторный расчёт ROC AUC не совпал для {label}")
    return {
        "city": city,
        "niche": niche,
        "points_before": first["points"],
        "points_after": last["points"],
        "controls_before": first["controls"],
        "controls_after": last["controls"],
        "same_catalog": same_catalog,
        "auc_before": first["roc_auc"],
        "auc_after": last["roc_auc"],
        "auc_delta": last["roc_auc"] - first["roc_auc"],
        "passed": last["roc_auc"] >= first["roc_auc"],
        "auc_without_exclusion_before": first["naive_auc"],
        "auc_without_exclusion_after": last["naive_auc"],
        "lift_before": first["lift"],
        "lift_after": last["lift"],
        "seed": seed,
        "pairwise_check_error": check_error,
    }


def parameter_rows(node: Any, parts: tuple[str, ...] = ()) -> Iterator[tuple[str, Mapping]]:
    if not isinstance(node, dict):
        return
    if PARAMETER_VALUES.intersection(node):
        yield ".".join(parts), node
    else:
        for name, value in node.items():
            yield from parameter_rows(value, (*parts, str(name)))


def provenance(research: Path) -> list[dict]:
    files = [*sorted((research / "niche_params").glob("*.yaml")), research / "economics" / "norms.yaml"]
    rows = []
    for path in files:
        for parameter, item in parameter_rows(load_yaml(path)):
            source = item.get("source")
            note = str(item.get("note") or "")
            rows.append(
                {
                    "file": path.relative_to(research).as_posix(),
                    "parameter": parameter,
                    "source": source,
                    "note": note,
                    "passed": bool(source) or "допущение" in note.casefold(),
                }
            )
    return rows


def get_json(client: TestClient, path: str, **kwargs: Any) -> Any:
    response = client.post(path, **kwargs) if "json" in kwargs else client.get(path, **kwargs)
    if not response.is_success:
        raise ValueError(f"{path}: HTTP {response.status_code}, {response.text}")
    return response.json()


def map_control(client: TestClient, data: Path, city: str, niche: str, cell: str) -> dict:
    lat, lon = h3.cell_to_latlng(cell)
    scores = pd.read_parquet(data / "scores" / f"{city}_{niche}.parquet", columns=["h3", "profit_p50"])
    archived = float(scores.loc[scores.h3.eq(cell), "profit_p50"].item())
    report = get_json(
        client,
        "/api/v2/economics",
        json={"city": city, "niche": niche, "demand": {"source": "geostart", "lat": lat, "lon": lon}},
    )
    current = report["metrics"]["profit_steady_month"]["p50"]
    difference = current - archived
    relative = abs(difference) / max(abs(archived), NEAR_ZERO_RUB)
    return {
        "map_center_lat": lat,
        "map_center_lon": lon,
        "map_profit_p50": archived,
        "map_center_profit_v2": current,
        "map_difference_rub": difference,
        "map_difference_share": relative,
        "map_passed": relative <= PROFIT_DELTA,
    }


def control_results(data: Path) -> list[dict]:
    os.environ.update(
        GEOSTART_DATA_DIR=str(data),
        GEOSTART_STORAGE="files",
        GEOSTART_USE_MOCKS="false",
        GEOSTART_AUTH_MODE="off",
    )
    from geostart.api.main import app

    client = TestClient(app)
    rows = []
    premises = {"area_m2": CONTROL_AREA_M2, "rent_rub_m2_month": CONTROL_RENT_RUB_M2_MONTH}
    try:
        for city, niche, address in CONTROL_POINTS:
            matches = get_json(client, "/api/v1/search", params={"city": city, "q": address.replace(",", "")})
            point = next((row for row in matches if row["address"].casefold() == address.casefold()), None)
            if point is None:
                raise ValueError(f"Адрес не найден в архиве: {city}, {address}")
            location = {"lat": point["lat"], "lon": point["lon"]}
            v1 = get_json(
                client, "/api/v1/report", json={"city": city, "niche": niche, **location, **premises}
            )
            v2 = get_json(
                client,
                "/api/v2/economics",
                json={
                    "city": city,
                    "niche": niche,
                    "premises": premises,
                    "demand": {"source": "geostart", **location},
                    "start_year": CONTROL_YEAR,
                    "start_month": CONTROL_MONTH,
                },
            )
            report_profit = v1["profit_month_p50"]
            economics_profit = v2["metrics"]["profit_steady_month"]["p50"]
            difference = economics_profit - report_profit
            relative = abs(difference) / max(abs(report_profit), NEAR_ZERO_RUB)
            cell = v1["location"]["h3"]
            map_result = map_control(client, data, city, niche, cell)
            rows.append(
                {
                    "city": city,
                    "niche": niche,
                    "address": address,
                    **location,
                    "h3": cell,
                    **premises,
                    "profit_v1": report_profit,
                    "profit_v2": economics_profit,
                    "difference_rub": difference,
                    "difference_share": relative,
                    "passed": relative <= PROFIT_DELTA,
                    "revenue_v1": v1["revenue_month"]["p50"],
                    "revenue_v2": v2["demand"]["revenue_steady_month"]["p50"],
                    "tax_v2": v2["tax"]["name"],
                    "payback_v2": v2["metrics"]["payback_months"]["p50"],
                    "archived_map_h3": h3.latlng_to_cell(
                        point["lat"], point["lon"], h3.get_resolution(v1["location"]["h3"])
                    ),
                    "risk_v1": v1["risk_level"],
                    **map_result,
                }
            )
            print(
                f"{city} {niche} {address}: v1 {report_profit:.2f}, "
                f"v2 {economics_profit:.2f}, разница {relative:.6%}, "
                f"карта и центр H3 {map_result['map_difference_share']:.6%}",
                flush=True,
            )
    finally:
        client.close()
    return rows


def evaluate_archives(before: Path, after: Path, output: Path, research: Path) -> None:
    rows = []
    auc = []
    for city in load_cities():
        features_before, competitors_before = load_demand_inputs(city.code, before)
        features_after, competitors_after = load_demand_inputs(city.code, after)
        for niche in load_niches():
            label = f"{city.code}_{niche.code}"
            old_scores = archived_scores(before, label, features_before)
            new_scores = archived_scores(after, label, features_after)
            old_competitors = competitors_for_niche(competitors_before, niche.code)
            new_competitors = competitors_for_niche(competitors_after, niche.code)
            parameters = city_parameters(
                load_yaml(research / "niche_params" / f"{niche.code}.yaml"), city.code
            )
            rows.append(distribution(city.code, niche.code, new_scores, new_competitors, parameters))
            auc.append(
                auc_pair(
                    city.code,
                    niche.code,
                    (features_before, old_competitors, old_scores),
                    (features_after, new_competitors, new_scores),
                    parameters,
                )
            )
            print(f"{label}: ROC AUC {auc[-1]['auc_before']:.6f} -> {auc[-1]['auc_after']:.6f}", flush=True)
        write_rows(output / "city_niche.csv", rows)
        write_rows(output / "roc_auc.csv", auc)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Проверить критерии готовности модели на двух архивах ГеоСтарта"
    )
    parser.add_argument("--before", required=True, type=Path)
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    research = settings.research_dir()
    with TemporaryDirectory(prefix="geostart-m7-", dir=args.output_dir) as temporary:
        before = Path(temporary) / "before" / "data"
        after = Path(temporary) / "after" / "data"
        write_rows(
            args.output_dir / "archives.csv",
            [
                open_release(args.before, before, BEFORE_RELEASE),
                open_release(args.after, after, AFTER_RELEASE),
            ],
        )
        parameters = provenance(research)
        write_rows(args.output_dir / "parameters.csv", parameters)
        write_rows(
            args.output_dir / "missing_sources.csv",
            [row for row in parameters if not row["passed"]],
            tuple(parameters[0]),
        )
        write_rows(args.output_dir / "controls.csv", control_results(after))
        evaluate_archives(before, after, args.output_dir, research)


if __name__ == "__main__":
    main()
