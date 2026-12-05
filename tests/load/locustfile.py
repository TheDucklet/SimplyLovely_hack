from functools import cache
from itertools import count
from random import Random
from typing import ClassVar

import pandas as pd
from locust import HttpUser, constant, task

from geostart.settings import processed_dir

SEED = 2026
ADDRESS_COUNT = 128
TIMEOUT = 45
CITIES = ("moscow", "tula", "yaroslavl", "saint_petersburg", "novosibirsk", "yekaterinburg")
NICHES = ("coffee", "pickup_point", "grocery", "beauty_salon", "fast_food", "bakery", "flowers")
PILOT_CITY = "moscow"
PILOT_NICHE = "coffee"
REPORT = "/api/v1/report"
ECONOMICS = "/api/v2/economics"
HEXES = "/api/v1/hexes"
SEARCH = "/api/v1/search"
ROUTES = (REPORT, ECONOMICS, HEXES, SEARCH)
WEIGHTS = (50, 30, 15, 5)
USER_IDS = count()
type Address = tuple[str, float, float]


@cache
def address_sample(city: str) -> tuple[Address, ...]:
    directory = processed_dir(city)
    columns = ["address", "lat", "lon", "h3"]
    addresses = pd.read_parquet(directory / "addresses.parquet", columns=columns).dropna()
    cells = pd.read_parquet(directory / "hex_features.parquet", columns=["h3"])
    eligible = addresses.loc[addresses.h3.isin(cells.h3), columns[:-1]]
    eligible = eligible.drop_duplicates().sort_values(["address", "lat", "lon"])
    if eligible.empty:
        raise ValueError(f"В адресной витрине города {city} нет адресов в расчётных ячейках")
    sample = Random(SEED).sample(
        list(eligible.itertuples(index=False, name=None)), min(ADDRESS_COUNT, len(eligible))
    )
    return tuple(sample)


def request_args(route: str, city: str, niche: str, point: Address) -> tuple[str, dict]:
    address, lat, lon = point
    pair = {"city": city, "niche": niche}
    if route == REPORT:
        return "POST", {"json": pair | {"lat": lat, "lon": lon}}
    if route == ECONOMICS:
        return "POST", {
            "json": pair
            | {
                "demand": {"source": "geostart", "lat": lat, "lon": lon},
                "start_month": 1,
                "start_year": 2027,
            }
        }
    if route == HEXES:
        return "GET", {"params": pair}
    return "GET", {"params": {"city": city, "q": address}}


class LocationUser(HttpUser):
    cities: ClassVar[tuple[str, ...]] = CITIES
    niches: ClassVar[tuple[str, ...]] = NICHES
    wait_time = constant(0)

    def on_start(self) -> None:
        self.random = Random(SEED + next(USER_IDS))

    @task
    def open_location(self) -> None:
        route = self.random.choices(ROUTES, weights=WEIGHTS)[0]
        city = self.random.choice(self.cities)
        niche = self.random.choice(self.niches)
        point = self.random.choice(address_sample(city))
        method, options = request_args(route, city, niche, point)
        self.client.request(method, route, name=route, timeout=TIMEOUT, **options)
