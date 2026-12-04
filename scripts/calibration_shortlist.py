import argparse
import csv
import logging
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import numpy as np
import pandas as pd
from coffee_calibration import address_parts, normalized_name
from numpy.typing import NDArray

from geostart.model.demand import distances_m
from geostart.settings import REPOSITORY_ROOT, processed_dir, research_dir

CITY_CODES = {"москва": "moscow", "тула": "tula"}
CITY_LABELS = {"moscow": "Москва", "tula": "Тула"}
YEARS = {2024, 2025}
MIN_REVENUE_RUB = 3_000_000
MAX_REVENUE_RUB = 60_000_000
DEFAULT_LIMIT = 30
MAX_ADDRESSES = 3
MAX_ADDRESS_DISTANCE_M = 80
MIN_PARTIAL_NAME_LENGTH = 5
GENERIC_NAMES = {"кафе", "кофе", "кофейня", "coffee", "cafe", "coffee shop", "буфет", "бар", "столовая"}
STREET_TYPES = {
    "улица",
    "проспект",
    "переулок",
    "проезд",
    "бульвар",
    "набережная",
    "площадь",
    "шоссе",
    "аллея",
    "тупик",
    "тракт",
    "линия",
    "квартал",
}
LEGAL_PREFIX = re.compile(r"^(?:ооо|общество с ограниченной ответственностью)\s+", re.IGNORECASE)
BUILDING_SUFFIX = re.compile(r"^(?:корпус|корп|к|строение|стр|с)\.?\s*\d+[а-яa-z]?$", re.IGNORECASE)
FIELDS = (
    "inn",
    "name",
    "city",
    "legal_address",
    "years",
    "revenue_by_year",
    "catalog_matches",
    "catalog_addresses",
    "yandex_url",
    "twogis_url",
    "report_url",
    "bo_url",
    "single_point",
    "point_address",
    "point_url",
    "checked_note",
)
LOGGER = logging.getLogger(__name__)
type Coordinates = tuple[float, float]
type AddressKey = tuple[str, str]


@dataclass(frozen=True)
class CityCatalog:
    points: pd.DataFrame
    addresses: pd.DataFrame
    coordinates: NDArray[np.float64]
    address_index: dict[AddressKey, list[int]]


def join_key(row: dict[str, str]) -> tuple[str, str]:
    city = row["city"].casefold().strip()
    return CITY_CODES.get(city, city), normalized_name(row["name"]).replace(" ", "")


def load_organizations(directory: Path) -> list[list[dict[str, str]]]:
    with (directory / "candidates.csv").open(encoding="utf-8-sig", newline="") as stream:
        candidate_keys = {join_key(row) for row in csv.DictReader(stream)}
    groups = defaultdict(list)
    with (directory / "gir_bo_coffee.csv").open(encoding="utf-8-sig", newline="") as stream:
        for report in csv.DictReader(stream):
            city, name = join_key(report)
            if (
                city in CITY_LABELS
                and name
                and (city, name) in candidate_keys
                and int(report["year"]) in YEARS
            ):
                groups[report["inn"], city].append(report | {"city": city})
    organizations = []
    for reports in groups.values():
        if not any(MIN_REVENUE_RUB <= int(report["revenue_rub"]) <= MAX_REVENUE_RUB for report in reports):
            continue
        if len({report["year"] for report in reports}) != len(reports):
            raise ValueError(f"В отчётности повторяется год у ИНН {reports[0]['inn']}")
        organizations.append(sorted(reports, key=lambda report: int(report["year"])))
    return organizations


def street_without_type(street: str) -> str:
    return " ".join(token for token in street.split() if token not in STREET_TYPES)


def house_key(house: str) -> str:
    return re.sub(r"(?<=\d)-(?=[а-яa-z]$)", "", house)


def load_catalog(city: str) -> CityCatalog:
    directory = processed_dir(city)
    points = pd.read_parquet(
        directory / "competitors.parquet",
        columns=["source", "poi_id", "name", "brand", "lat", "lon"],
        filters=[("niche", "==", "coffee")],
    ).drop_duplicates(["source", "poi_id"])
    points["name_key"] = points.name.map(normalized_name)
    points["brand_key"] = points.brand.map(normalized_name)
    addresses = pd.read_parquet(directory / "addresses.parquet", columns=["address", "lat", "lon", "h3"])
    addresses = addresses.dropna(subset=["address", "lat", "lon"]).sort_values(["address", "lat", "lon"])
    index = defaultdict(list)
    for position, address in enumerate(addresses.address):
        street, house = address_parts(address)
        if street and house:
            index[street_without_type(street), house_key(house)].append(position)
    return CityCatalog(points, addresses, addresses[["lat", "lon"]].to_numpy(dtype=float), dict(index))


def legal_coordinates(address: str, catalog: CityCatalog) -> Coordinates | None:
    parts = [part.strip() for part in address.split(",")]
    building = parts[:2]
    building.extend(part for part in parts[2:] if BUILDING_SUFFIX.fullmatch(part))
    street, house = address_parts(", ".join(building))
    choices = catalog.addresses.iloc[
        catalog.address_index.get((street_without_type(street), house_key(house)), [])
    ]
    exact = choices.loc[choices.address.map(lambda value: address_parts(value)[0]).eq(street)]
    if not exact.empty:
        choices = exact
    if choices.h3.nunique() != 1:
        return None
    row = choices.iloc[0]
    return float(row.lat), float(row.lon)


def similar_name(query: str, candidate: str) -> bool:
    if not query or not candidate:
        return False
    if query.replace(" ", "") == candidate.replace(" ", ""):
        return True
    short, long = sorted((query, candidate), key=len)
    return (
        len(short) >= MIN_PARTIAL_NAME_LENGTH and short not in GENERIC_NAMES and f" {short} " in f" {long} "
    )


def distances_from(point: Coordinates, destinations: NDArray[np.float64]) -> NDArray[np.float64]:
    return distances_m(np.broadcast_to(point, destinations.shape), destinations)


def catalog_results(query: str, legal_address: str, catalog: CityCatalog) -> tuple[int, str]:
    points = catalog.points
    matching = points.loc[
        points.name_key.map(lambda value: similar_name(query, value))
        | points.brand_key.map(lambda value: similar_name(query, value))
    ].copy()
    total = len(matching)
    if not total:
        return 0, ""
    matching = matching.dropna(subset=["lat", "lon"])
    origin = legal_coordinates(legal_address, catalog)
    if origin is not None:
        matching["distance"] = distances_from(origin, matching[["lat", "lon"]].to_numpy(dtype=float))
        matching = matching.sort_values(["distance", "source", "poi_id"])
    else:
        matching = matching.sort_values(["name_key", "source", "poi_id"])
        LOGGER.info(
            "Юридический адрес не привязан к витрине. Совпадения для «%s» даны в порядке названий.", query
        )
    addresses = []
    for lat, lon in matching[["lat", "lon"]].itertuples(index=False, name=None):
        distances = distances_from((lat, lon), catalog.coordinates)
        if not distances.size:
            break
        closest = int(distances.argmin())
        if distances[closest] <= MAX_ADDRESS_DISTANCE_M:
            address = catalog.addresses.iloc[closest].address
            if address not in addresses:
                addresses.append(address)
            if len(addresses) == MAX_ADDRESSES:
                break
    return total, " | ".join(addresses)


def build_row(reports: list[dict[str, str]], catalog: CityCatalog) -> dict[str, str | int]:
    current = reports[-1]
    inn, name, city = current["inn"], current["name"], current["city"]
    query = LEGAL_PREFIX.sub("", name.strip()).strip('"«»„“” ')
    address = current["address"]
    matches, addresses = catalog_results(normalized_name(name), address, catalog)
    return {
        "inn": inn,
        "name": name,
        "city": city,
        "legal_address": address,
        "years": ", ".join(report["year"] for report in reports),
        "revenue_by_year": " | ".join(f"{r['year']}={r['revenue_rub']}" for r in reports),
        "catalog_matches": matches,
        "catalog_addresses": addresses,
        "yandex_url": "https://yandex.ru/maps/?text=" + quote(f"{CITY_LABELS[city]}, {query}", safe=""),
        "twogis_url": f"https://2gis.ru/{city}/search/" + quote(query, safe=""),
        "report_url": current["report_url"],
        "bo_url": "https://bo.nalog.gov.ru/search?query=" + quote(inn, safe=""),
    }


def rank(row: dict[str, str | int]) -> tuple[bool, bool, bool, str, str]:
    name = normalized_name(row["name"])
    matches = row["catalog_matches"]
    generic = name in GENERIC_NAMES
    return matches != 1 or generic, generic, matches == 0, name, str(row["inn"])


def main() -> None:
    parser = argparse.ArgumentParser(description="Собрать список кофеен для ручной проверки")
    parser.add_argument("--output", type=Path, default=REPOSITORY_ROOT / ".team/out/p1/shortlist.csv")
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("Укажите положительный предел строк")
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    organizations = load_organizations(research_dir() / "coffee")
    catalogs = {
        city: load_catalog(city) for city in sorted({reports[-1]["city"] for reports in organizations})
    }
    rows = [build_row(reports, catalogs[reports[-1]["city"]]) for reports in organizations]
    rows = sorted(rows, key=rank)[: args.limit]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    LOGGER.info("Список записан в %s. Строк %d.", args.output, len(rows))


if __name__ == "__main__":
    main()
