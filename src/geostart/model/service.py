import json
from dataclasses import dataclass, field, replace
from functools import cached_property, lru_cache
from math import ceil
from pathlib import Path
from typing import TYPE_CHECKING

import h3
import numpy as np
import pandas as pd
import yaml
from shapely.geometry import Point, shape
from shapely.ops import unary_union

from geostart import settings
from geostart.config import get_city, get_niche
from geostart.economics.taxes import MOSCOW as MOSCOW_CODE
from geostart.model.assumptions import (
    PARAMETER_NAMES,
    demand_assumptions,
    fallback_salary_assumption,
    profession_salary,
    resolve_rent,
    tax_assumptions,
    wage_assumptions,
)
from geostart.model.data import city_directory, competitors_for_niche, scores_directory
from geostart.model.demand import (
    GRID_EDGE_SAFETY_FACTOR,
    GRID_RADIUS_MARGIN,
    QUANTILES,
    DemandModel,
    distances_m,
    preparation_distance,
    prepare_model,
    sample_parameters,
)
from geostart.model.factors import COMPETITOR_RADIUS_M, explain_factors
from geostart.model.finance import (
    risk_levels,
)
from geostart.model.simulation import revenue_limits, simulate_revenues
from geostart.model.spatial import CellNeighborhood
from geostart.research import city_parameters
from geostart.schemas import (
    Assumption,
    LocationReport,
    MoneyRange,
    MonthlyCosts,
    NearbyCompetitor,
    PaybackShare,
    ReportLocation,
)
from geostart.settings import storage_mode
from geostart.storage import reader

if TYPE_CHECKING:
    from geostart.economics.grid import GridFinance

MIN_CALIBRATION_CELLS = 5
CONTEXT_CACHE_SIZE = 48
CALIBRATION_STEPS = 40
CAPPED_TARGET_SHARE = 0.95
MIN_REVENUE_SCALE = 0.2
MAX_REVENUE_SCALE = 5.0
ASSUMPTION_NAMES = {
    "area_m2": ("Площадь помещения", "м²"),
    "staff_count": ("Число сотрудников", "чел."),
    "cogs_share_of_revenue": ("Доля себестоимости", "доля"),
    "other_opex_rub": ("Прочие расходы", "₽/месяц"),
    "capex_rub": ("Капитальные затраты", "₽"),
}
TAX_NAMES = {
    "usn_income_rate": "Ставка УСН с доходов",
    "usn_income_minus_expenses_rate": "Ставка УСН с разницы",
    "vat_threshold_usn_rub_year": "Порог НДС исследования",
    "moscow_trade_fee_rub_quarter": "Торговый сбор исследования",
}


@dataclass(frozen=True)
class CityInputs:
    directory: Path
    features: pd.DataFrame
    competitors: pd.DataFrame
    wages: pd.DataFrame
    rents: pd.DataFrame
    parameters: dict
    taxes: dict
    salary: float
    data_version: str
    city: str = ""
    rent_adjustment: dict = field(default_factory=dict)
    district_okrugs: dict = field(default_factory=dict)
    salary_fallback: bool = False


def input_revision(city: str, niche: str) -> tuple:
    directory = city_directory(city)
    root = settings.research_dir()
    paths = [*directory.iterdir(), root / "niche_params" / f"{niche}.yaml", root / "rent" / f"{city}.csv"]
    paths.extend(
        (root / "taxes" / "2026.yaml", settings.config_dir() / "population" / "moscow_districts.csv")
    )
    paths.extend(root.joinpath("rent").glob("*.yaml"))
    return tuple(
        (str(path.resolve()), path.stat().st_mtime_ns, path.stat().st_size)
        for path in paths
        if path.is_file()
    )


def load_inputs(city: str, niche: str) -> CityInputs:
    get_city(city)
    get_niche(niche)
    return cached_inputs(city, niche, input_revision(city, niche))


@lru_cache(maxsize=CONTEXT_CACHE_SIZE)
def cached_inputs(city: str, niche: str, revision: tuple) -> CityInputs:
    get_city(city)
    niche_config = get_niche(niche)
    directory = city_directory(city)
    root = settings.research_dir()
    with (root / "niche_params" / f"{niche}.yaml").open(encoding="utf-8") as stream:
        parameters = city_parameters(yaml.safe_load(stream), city)
    with (root / "taxes" / "2026.yaml").open(encoding="utf-8") as stream:
        taxes = yaml.safe_load(stream)
    adjustment_path = root / "rent" / "location_adjustments.yaml"
    adjustment = (
        yaml.safe_load(adjustment_path.read_text(encoding="utf-8")) if adjustment_path.is_file() else {}
    )
    district_path = settings.config_dir() / "population" / "moscow_districts.csv"
    districts = (
        pd.read_csv(district_path).set_index("district").okrug.to_dict() if district_path.is_file() else {}
    )
    if storage_mode() == "postgres":
        frames = reader.db_model_frames(city)
        features = frames["features"]
        competitors = frames["competitors"]
    else:
        features = pd.read_parquet(directory / "hex_features.parquet")
        competitors = pd.read_parquet(directory / "competitors.parquet")
    if niche_config.competitor_niche is not None:
        competitors = competitors_for_niche(competitors, niche)
    wages = pd.read_parquet(directory / "wages.parquet")
    profession = parameters["costs"]["wage_profession"]
    salary, salary_fallback = profession_salary(wages, profession)
    return CityInputs(
        directory,
        features,
        competitors,
        wages,
        pd.read_csv(root / "rent" / f"{city}.csv"),
        parameters,
        taxes,
        salary,
        pd.to_datetime(wages["collected_at"]).max().date().isoformat(),
        city,
        adjustment,
        districts,
        salary_fallback,
    )


@dataclass(frozen=True)
class CityContext:
    inputs: CityInputs
    samples: pd.DataFrame
    nearby: list[np.ndarray]
    cells: dict[str, int]
    addresses: pd.DataFrame
    neighborhood: CellNeighborhood

    @cached_property
    def model(self) -> DemandModel:
        return prepare_model(
            self.inputs.features,
            self.inputs.competitors,
            str(self.inputs.parameters["niche"]),
            preparation_distance(self.samples),
            self.neighborhood,
        )

    @cached_property
    def calibration(self) -> "RevenueCalibration":
        return calibrate_revenue(self)

    @cached_property
    def scaled_model(self) -> DemandModel:
        return replace(self.model, revenue_scale=self.calibration.scale)

    @cached_property
    def offsets(self) -> np.ndarray:
        counts = np.bincount(self.model.origin_indices, minlength=len(self.inputs.features))
        return np.concatenate([[0], np.cumsum(counts)])


@dataclass(frozen=True)
class RevenueCalibration:
    scale: float
    model_p50: float | None
    benchmark_p50: float | None
    occupied_cells: int
    source: str | None
    capped: bool = False


def occupied_mask(context: CityContext) -> np.ndarray:
    niche = str(context.inputs.parameters["niche"])
    competitors = context.inputs.competitors
    occupied = set(competitors.loc[competitors.niche.eq(niche), "h3"])
    return context.inputs.features["h3"].isin(occupied).to_numpy()


def calibrate_revenue(context: CityContext) -> RevenueCalibration:
    reference = context.inputs.parameters.get("benchmarks", {}).get("revenue_rub_month")
    target = None if not isinstance(reference, dict) else reference.get("p50")
    mask = occupied_mask(context)
    if target is None or mask.sum() < MIN_CALIBRATION_CELLS:
        return RevenueCalibration(1.0, None, None if target is None else float(target), int(mask.sum()), None)
    raw = simulate_revenues(context.model, context.samples, limited=False)[:, mask]
    limits = revenue_limits(context.model, context.samples)[:, None]

    def occupied_p50(scale: float) -> float:
        return float(np.median(np.median(np.minimum(raw * scale, limits), axis=0)))

    base_p50 = occupied_p50(1.0)
    if base_p50 <= 0:
        return RevenueCalibration(1.0, None, float(target), int(mask.sum()), None)
    goal = float(target)
    ceiling = occupied_p50(MAX_REVENUE_SCALE)
    capped = ceiling < goal
    if capped:
        goal = ceiling * CAPPED_TARGET_SHARE
    low, high = MIN_REVENUE_SCALE, MAX_REVENUE_SCALE
    if occupied_p50(low) > goal:
        scale = low
    else:
        for _ in range(CALIBRATION_STEPS):
            middle = (low * high) ** 0.5
            low, high = (middle, high) if occupied_p50(middle) < goal else (low, middle)
        scale = (low * high) ** 0.5
    return RevenueCalibration(
        scale, base_p50, float(target), int(mask.sum()), reference.get("source"), capped
    )


def city_context(city: str, niche: str) -> CityContext:
    return cached_context(city, niche, input_revision(city, niche))


@lru_cache(maxsize=CONTEXT_CACHE_SIZE)
def cached_context(city: str, niche: str, revision: tuple) -> CityContext:
    inputs = cached_inputs(city, niche, revision)
    samples = sample_parameters(niche, inputs.parameters["demand"])
    selected = inputs.competitors.loc[inputs.competitors.niche.eq(niche)]
    cells = list(dict.fromkeys([*inputs.features.h3, *selected.h3]))
    return CityContext(
        inputs,
        samples,
        nearby_indices(inputs.features, inputs.competitors, niche),
        {cell: index for index, cell in enumerate(cells)},
        reader.db_model_frames(city)["addresses"]
        if storage_mode() == "postgres"
        else pd.read_parquet(inputs.directory / "addresses.parquet"),
        CellNeighborhood.build(cells, preparation_distance(samples)),
    )


def local_demand_model(context: CityContext, features: pd.DataFrame) -> DemandModel:
    from geostart.model.demand import competitor_attractiveness

    source_indices = np.array([context.cells[cell] for cell in features.h3])
    niche = str(context.inputs.parameters["niche"])
    selected = context.inputs.competitors.loc[context.inputs.competitors.niche.eq(niche)]
    cells = list(dict.fromkeys([*features.h3, *selected.h3]))
    old_indices = np.array([context.cells[cell] for cell in cells])
    mapping = np.full(len(context.cells), -1, dtype=int)
    mapping[old_indices] = np.arange(len(cells))
    if "model" in context.__dict__:
        edges = np.concatenate(
            [np.arange(context.offsets[index], context.offsets[index + 1]) for index in source_indices]
        )
        global_origins = context.model.origin_indices[edges]
        global_destinations = context.model.destination_indices[edges]
        global_distances = context.model.distances[edges]
    else:
        global_origins, global_destinations, global_distances = context.neighborhood.edges(source_indices)
    keep = mapping[global_destinations] >= 0
    origins = mapping[global_origins[keep]]
    destinations = mapping[global_destinations[keep]]
    order = np.lexsort((destinations, origins))
    attraction = np.zeros(len(cells))
    indices = {cell: index for index, cell in enumerate(cells)}
    np.add.at(attraction, selected.h3.map(indices).to_numpy(dtype=int), competitor_attractiveness(selected))
    return DemandModel(
        features.copy(deep=True),
        niche,
        origins[order],
        destinations[order],
        global_distances[keep][order],
        attraction,
        preparation_distance(context.samples),
    )


@lru_cache(maxsize=32)
def cached_location(
    city: str, niche: str, revision: tuple, cell: str
) -> tuple[pd.DataFrame, int, DemandModel]:
    context = cached_context(city, niche, revision)
    radius = preparation_distance(context.samples)
    features, candidate_index = local_features(context.inputs, cell, radius)
    model = (
        local_demand_model(context, features)
        if cell in context.cells and cell in set(context.inputs.features.h3)
        else prepare_model(features, context.inputs.competitors, niche, radius)
    )
    return features, candidate_index, replace(model, revenue_scale=context.calibration.scale)


def rent_rates(inputs: CityInputs, features: pd.DataFrame) -> np.ndarray:
    rates = {district: resolve_rent(inputs.rents, district)[0] for district in features["district"].unique()}
    return features["district"].map(rates).to_numpy(dtype=float) * rent_multipliers(inputs, features)


def rent_multipliers(inputs: CityInputs, features: pd.DataFrame) -> np.ndarray:
    result = np.ones(len(features))
    rule = inputs.rent_adjustment
    if not rule or inputs.city != rule["city"] or "metro_dist_m" not in features:
        return result
    okrugs = features.district.map(inputs.district_okrugs)
    selected = (
        okrugs.notna()
        & okrugs.ne(rule["excluded_okrug"])
        & features.metro_dist_m.gt(float(rule["metro_distance_threshold_m"]))
    )
    result[selected.to_numpy()] = float(rule["far_metro_multiplier"])
    return result


def run_simulation(
    inputs: CityInputs,
    model: DemandModel,
    samples: pd.DataFrame,
    area_m2: float | None = None,
    rent_rub_m2_month: float | None = None,
) -> tuple[np.ndarray, "GridFinance"]:
    from geostart.economics.grid import grid_finance
    from geostart.economics.service import CENTRAL_OKRUG

    revenues = simulate_revenues(model, samples)
    rates = rent_rates(inputs, model.features)
    if rent_rub_m2_month is not None:
        rates = np.full(len(model.features), rent_rub_m2_month)
    central = None
    if inputs.city == MOSCOW_CODE:
        okrugs = model.features["district"].map(inputs.district_okrugs)
        central = (okrugs.isna() | okrugs.eq(CENTRAL_OKRUG)).to_numpy()
    finance = grid_finance(
        inputs.city, str(inputs.parameters["niche"]), revenues, rates, central=central, area_m2=area_m2
    )
    return revenues, finance


def nearby_indices(features: pd.DataFrame, competitors: pd.DataFrame, niche: str) -> list[np.ndarray]:
    selected = competitors.loc[competitors["niche"].eq(niche)].reset_index(drop=True)
    coordinates = selected[["lat", "lon"]].to_numpy(dtype=float)
    groups = selected.groupby("h3", sort=False).indices
    resolution = h3.get_resolution(features.iloc[0]["h3"])
    radius = (
        ceil(
            COMPETITOR_RADIUS_M
            / (h3.average_hexagon_edge_length(resolution, unit="m") * GRID_EDGE_SAFETY_FACTOR)
        )
        + GRID_RADIUS_MARGIN
    )
    result = []
    for cell in features["h3"]:
        candidates = [groups[neighbor] for neighbor in h3.grid_disk(cell, radius) if neighbor in groups]
        indices = np.concatenate(candidates) if candidates else np.array([], dtype=int)
        center = np.array(h3.cell_to_latlng(cell))
        distances = distances_m(np.tile(center, (len(indices), 1)), coordinates[indices])
        result.append(indices[distances <= COMPETITOR_RADIUS_M])
    return result


def score_city(city: str, niche: str) -> pd.DataFrame:
    context = city_context(city, niche)
    inputs, samples, model = context.inputs, context.samples, context.scaled_model
    revenues, finance = run_simulation(inputs, model, samples)
    quantiles = np.quantile(revenues, QUANTILES, axis=0)
    profit_p50 = np.median(finance.profits, axis=0)
    counts = [len(indices) for indices in context.nearby]
    scores = pd.DataFrame(
        {
            "h3": inputs.features["h3"].to_numpy(),
            "revenue_p10": quantiles[0],
            "revenue_p50": quantiles[1],
            "revenue_p90": quantiles[2],
            "profit_p50": profit_p50,
            "payback_months_p50": finance.payback_p50(),
            "risk_level": risk_levels(finance.profits),
            "competitors_500m": counts,
        }
    )
    directory = scores_directory()
    directory.mkdir(parents=True, exist_ok=True)
    scores.to_parquet(directory / f"{city}_{niche}.parquet", index=False)
    return scores


def validate_location(inputs: CityInputs, lat: float, lon: float, city: str) -> None:
    if not np.isfinite([lat, lon]).all() or not -90 <= lat <= 90 or not -180 <= lon <= 180:
        raise ValueError("Координаты должны быть конечными и в допустимом диапазоне")
    with (inputs.directory / "boundary.geojson").open(encoding="utf-8") as stream:
        boundary = json.load(stream)
    if boundary["type"] == "FeatureCollection":
        geometry = unary_union([shape(feature["geometry"]) for feature in boundary["features"]])
    elif boundary["type"] == "Feature":
        geometry = shape(boundary["geometry"])
    else:
        geometry = shape(boundary)
    if not geometry.covers(Point(lon, lat)):
        raise ValueError(f"Точка вне границ города {city}, выберите место внутри границы")


def local_features(inputs: CityInputs, cell: str, radius_m: float) -> tuple[pd.DataFrame, int]:
    coordinates = np.array([h3.cell_to_latlng(item) for item in inputs.features["h3"]])
    center = np.array(h3.cell_to_latlng(cell))
    distances = distances_m(np.tile(center, (len(coordinates), 1)), coordinates)
    features = inputs.features.loc[distances <= radius_m].copy().reset_index(drop=True)
    if cell not in set(features["h3"]):
        empty = {column: 0 for column in inputs.features.columns}
        empty.update(h3=cell, lat=center[0], lon=center[1], district="Без ставки района", metro_dist_m=np.nan)
        features = pd.concat([features, pd.DataFrame([empty])], ignore_index=True)
    candidate_index = int(np.flatnonzero(features["h3"].eq(cell))[0])
    return features, candidate_index


def report_assumptions(inputs: CityInputs, district: str, city: str) -> list[Assumption]:
    parameters = inputs.parameters
    assumptions = demand_assumptions(parameters)
    for name, bounds in parameters["demand"].items():
        if bounds.get("source"):
            assumptions.append(
                Assumption(
                    name=PARAMETER_NAMES.get(name, name),
                    value=float(bounds["p50"]),
                    unit="",
                    source=bounds["source"],
                )
            )
    for code, (name, unit) in ASSUMPTION_NAMES.items():
        bounds = parameters["capex_rub"] if code == "capex_rub" else parameters["costs"][code]
        explanation = "" if bounds.get("source") else " – условное значение без подтверждённого источника"
        assumptions.append(
            Assumption(
                name=name + explanation, value=float(bounds["p50"]), unit=unit, source=bounds.get("source")
            )
        )
    for code, name in TAX_NAMES.items():
        bounds = inputs.taxes[code]
        if code == "moscow_trade_fee_rub_quarter" and not bounds["applies_to"]:
            continue
        explanation = (
            " – условное значение исследования" if inputs.taxes.get("status") == "placeholder" else ""
        )
        assumptions.append(
            Assumption(
                name=name + explanation,
                value=bounds["value"],
                unit=bounds["unit"],
                source=bounds.get("source"),
            )
        )
    assumptions.extend(wage_assumptions(inputs.wages, parameters["costs"]["wage_profession"]))
    if inputs.salary_fallback:
        assumptions.append(fallback_salary_assumption(parameters["costs"]["wage_profession"], inputs.salary))
    assumptions.append(
        Assumption(
            name="Медианная зарплата используемой профессии",
            value=inputs.salary,
            unit="₽/месяц",
            source="https://opendata.trudvsem.ru",
        )
    )
    _, fallback = resolve_rent(inputs.rents, district)
    assumptions.extend(fallback)
    rent_rows = inputs.rents.loc[inputs.rents["zone"].eq(district)]
    if not rent_rows.empty:
        row = rent_rows.iloc[0]
        assumptions.append(
            Assumption(
                name="Ставка аренды района",
                value=float(row.rent_rub_m2_month_p50),
                unit="₽/м² в месяц",
                source=None if pd.isna(row.source) else row.source,
            )
        )
    if inputs.rents["date"].eq("placeholder").any():
        assumptions.append(
            Assumption(name="Ставки аренды", value="Условные значения до исследования", unit="", source=None)
        )
    if city == "tula" and parameters["niche"] == "coffee":
        assumptions.append(
            Assumption(
                name="Неполная разметка кофеен OSM",
                value=(
                    f"В Туле известно {int(inputs.competitors.niche.eq('coffee').sum())} кофеен, "
                    "разметка источника неполная"
                ),
                unit="",
                source=None,
            )
        )
    assumptions.append(
        Assumption(
            name="Границы финансового расчёта",
            value=(
                "Постоянный месяц, взносы ИП и сезонность не учтены. "
                "НДС считается по годовому эквиваленту каждого сценария, "
                "месяц перехода и освобождение общепита по зарплатному критерию не моделируются."
            ),
            unit="",
            source=None,
        )
    )
    return assumptions


def evaluate_location(
    city: str,
    niche: str,
    lat: float,
    lon: float,
    area_m2: float | None = None,
    rent_rub_m2_month: float | None = None,
) -> LocationReport:
    for name, value in (("Площадь", area_m2), ("Аренда", rent_rub_m2_month)):
        if value is not None and (not np.isfinite(value) or value <= 0):
            raise ValueError(f"{name} должна быть положительной и конечной")
    inputs = load_inputs(city, niche)
    validate_location(inputs, lat, lon, city)
    cell = h3.latlng_to_cell(lat, lon, get_city(city).h3_resolution)
    context = city_context(city, niche)
    samples = context.samples
    features, candidate_index, model = cached_location(city, niche, input_revision(city, niche), cell)
    revenues, finance = run_simulation(inputs, model, samples, area_m2, rent_rub_m2_month)
    quantiles = np.quantile(revenues[:, candidate_index], QUANTILES)
    capex_p50 = float(np.median(finance.capex[:, candidate_index]))
    components = {
        name: float(np.median(getattr(finance, name)[:, candidate_index]))
        for name in ("rent", "payroll", "cogs", "taxes", "other")
    }
    components["taxes"] = float(np.median(finance.usn_taxes[:, candidate_index])) + float(
        np.median(finance.vat[:, candidate_index])
    )
    components["total"] = sum(components.values())
    profit_p50 = float(np.median(finance.profits[:, candidate_index]))
    payback_p50 = float(finance.payback_p50()[candidate_index])
    payback_shares = [
        PaybackShare(
            months=horizon,
            share_paid=float(simple[candidate_index]),
            share_paid_discounted=float(discounted[candidate_index]),
        )
        for horizon, (simple, discounted) in finance.paid_shares().items()
    ]
    selected = inputs.competitors.loc[inputs.competitors["niche"].eq(niche)].reset_index(drop=True)
    nearby = nearby_indices(features.iloc[[candidate_index]], inputs.competitors, niche)[0]
    center = np.array(h3.cell_to_latlng(cell))
    point_coordinates = selected.iloc[nearby][["lat", "lon"]].to_numpy(dtype=float)
    point_distances = distances_m(np.tile(center, (len(nearby), 1)), point_coordinates)
    competitor_reports = [
        NearbyCompetitor(
            name=str(row["name"] or "Без названия"),
            lat=row["lat"],
            lon=row["lon"],
            distance_m=float(distance),
        )
        for (_, row), distance in zip(selected.iloc[nearby].iterrows(), point_distances, strict=True)
    ]
    competitor_reports.sort(key=lambda competitor: competitor.distance_m)
    city_counts = np.array([len(indices) for indices in context.nearby])
    factors = explain_factors(
        model,
        candidate_index,
        inputs.features,
        inputs.competitors,
        city_counts,
        len(nearby),
        samples,
        float(quantiles[1]),
    )
    assumptions = report_assumptions(inputs, str(features.iloc[candidate_index].district), city)
    assumptions.extend(
        tax_assumptions(
            inputs.taxes,
            niche,
            inputs.salary,
            revenues[:, candidate_index],
            float(np.median(finance.usn_taxes[:, candidate_index])),
            finance.vat[:, candidate_index],
            str(finance.regimes[candidate_index]),
        )
    )
    calibration = context.calibration
    assumptions.append(
        Assumption(
            name="Калибровка уровня выручки",
            value=(
                f"Модель Хаффа определяет относительную привлекательность места, уровень выручки "
                f"умножен на {calibration.scale:.2f}, чтобы медиана по {calibration.occupied_cells} "
                f"ячейкам с действующими точками ниши совпала с отраслевым ориентиром "
                f"{calibration.benchmark_p50:,.0f} ₽ в месяц".replace(",", " ")
                + (
                    ". Ориентир выше пропускной способности точки, уровень поднят до 95% от предела"
                    if calibration.capped
                    else ""
                )
                if calibration.model_p50 is not None
                else "Ориентира выручки ниши в городе нет или мало действующих точек, уровень не калибровался"
            ),
            unit="",
            source=calibration.source,
        )
    )
    assumptions.append(
        Assumption(
            name="Прибыль в отчёте",
            value=(
                "Медиана прибыли установившегося месяца по сценариям расчёта с теми же расходами "
                "и налоговым режимом, что во вкладке «Финмодель». Медиана прибыли не равна разности "
                "медиан выручки и расходов"
            ),
            unit="",
            source=None,
        )
    )
    if any("эффект ограничен выручкой" in factor.name for factor in factors):
        assumptions.append(
            Assumption(
                name="Ограничение эффекта конкурентов",
                value=(
                    "Эффект представляет разницу с условным сценарием медианной конкуренции. "
                    "Его модуль ограничен выручкой точки. Оценка предназначена для сравнения сценариев."
                ),
                unit="",
                source=None,
            )
        )
    if rent_rub_m2_month is None:
        multiplier = float(rent_multipliers(inputs, features.iloc[[candidate_index]])[0])
        if multiplier != 1:
            rule = inputs.rent_adjustment
            assumptions.append(
                Assumption(
                    name="Множитель аренды по удалённости от метро вне ЦАО",
                    value=f"{multiplier:g}, порог {rule['metro_distance_threshold_m']} м, {rule['note']}",
                    unit="",
                    source=rule["source"],
                )
            )
            assumptions.append(
                Assumption(
                    name="Ставка аренды после поправки на метро",
                    value=float(rent_rates(inputs, features.iloc[[candidate_index]])[0]),
                    unit="₽/м² в месяц",
                    source=rule["source"],
                )
            )
    for name, value, unit in (
        ("Площадь пользователя", area_m2, "м²"),
        ("Ставка аренды пользователя", rent_rub_m2_month, "₽/м² в месяц"),
    ):
        if value is not None:
            assumptions.append(Assumption(name=name, value=value, unit=unit, source=None))
    if rent_rub_m2_month is not None:
        assumptions = [
            item
            for item in assumptions
            if not item.name.startswith(("Аренда района", "Ставка аренды района", "Ставки аренды"))
        ]
    if area_m2 is not None:
        assumptions = [item for item in assumptions if not item.name.startswith("Площадь помещения")]
    assumptions.append(
        Assumption(
            name="Расположение кандидата", value="Расчёт выполняется в центре ячейки H3", unit="", source=None
        )
    )
    if cell not in set(inputs.features["h3"]):
        assumptions.append(
            Assumption(
                name="Ячейка без признаков зданий",
                value="Собственные жители и рабочие места равны нулю, учитываются соседние ячейки",
                unit="",
                source=None,
            )
        )
    addresses = context.addresses
    matching = addresses.loc[addresses["h3"].eq(cell)]
    address = None
    if not matching.empty:
        distances = distances_m(np.tile([lat, lon], (len(matching), 1)), matching[["lat", "lon"]].to_numpy())
        address = str(matching.iloc[int(np.argmin(distances))].address)
    return LocationReport(
        city=city,
        niche=niche,
        location=ReportLocation(lat=lat, lon=lon, h3=cell, address=address),
        revenue_month=MoneyRange(p10=quantiles[0], p50=quantiles[1], p90=quantiles[2]),
        costs_month=MonthlyCosts(**components),
        profit_month_p50=profit_p50,
        capex_rub_p50=capex_p50,
        payback_months_p50=None if np.isnan(payback_p50) else payback_p50,
        payback_horizons=payback_shares,
        risk_level=str(risk_levels(finance.profits)[candidate_index]),
        factors=factors,
        competitors=competitor_reports,
        assumptions=assumptions,
        data_version=inputs.data_version,
    )
