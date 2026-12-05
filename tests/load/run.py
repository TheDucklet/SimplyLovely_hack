import argparse
import csv
import logging
import re
import subprocess
from functools import partial
from pathlib import Path
from time import perf_counter

import gevent
from locust.env import Environment
from locust.stats import PERCENTILES_TO_REPORT, StatsCSV
from locustfile import (
    CITIES,
    NICHES,
    PILOT_CITY,
    PILOT_NICHE,
    REPORT,
    ROUTES,
    TIMEOUT,
    LocationUser,
    address_sample,
    request_args,
)

STAGES = (1, 5, 10, 20, 40)
STEP_SECONDS = 120
WARM_SECONDS = 30
SETTLE_SECONDS = 5
RSS_INTERVAL = 2
RSS_PATTERN = re.compile(r"^VmRSS:\s+(\d+)", re.M)
LOGGER = logging.getLogger(__name__)


class PilotUser(LocationUser):
    cities = (PILOT_CITY,)
    niches = (PILOT_NICHE,)


TRAFFIC_PROFILES = {"pilot": PilotUser, "worst-case": LocationUser}


def process_rss(container: str) -> int:
    result = subprocess.run(
        ["docker", "exec", container, "cat", "/proc/1/status"], check=True, capture_output=True, text=True
    )
    match = RSS_PATTERN.search(result.stdout)
    if match is None:
        raise ValueError("В статусе процесса API отсутствует VmRSS")
    return int(match.group(1))


def check_routes(host: str, user_class: type[LocationUser]) -> None:
    import requests

    city, niche = user_class.cities[0], user_class.niches[0]
    for route in ROUTES:
        method, options = request_args(route, city, niche, address_sample(city)[0])
        response = requests.request(method, host + route, timeout=TIMEOUT, **options)
        response.raise_for_status()
        LOGGER.info("Проверен %s %s", method, route)


def csv_rows(path: Path, fields: tuple[str, ...], rows: list[tuple]) -> None:
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(fields)
        writer.writerows(rows)


def cold_memory(host: str, container: str, output: Path, cities: tuple[str, ...]) -> None:
    import requests

    readings = [(0, "", "", process_rss(container))]
    with requests.Session() as session:
        for city in cities:
            for niche in NICHES:
                method, options = request_args(REPORT, city, niche, address_sample(city)[0])
                response = session.request(method, host + REPORT, timeout=TIMEOUT, **options)
                response.raise_for_status()
                readings.append((len(readings), city, niche, process_rss(container)))
                csv_rows(output / "cold_rss.csv", ("step", "city", "niche", "rss_kib"), readings)
            LOGGER.info("Измерена последовательная загрузка города %s", city)


def write_locust_stats(environment: Environment, output: Path, users: int) -> None:
    stats = StatsCSV(environment, PERCENTILES_TO_REPORT)
    for name, save in (
        ("requests", stats.requests_csv),
        ("failures", stats.failures_csv),
        ("exceptions", stats.exceptions_csv),
    ):
        with (output / f"u{users}_{name}.csv").open("w", newline="", encoding="utf-8") as stream:
            save(csv.writer(stream))


def warm_up(host: str, seconds: int, user_class: type[LocationUser]) -> None:
    environment = Environment(user_classes=[user_class], host=host, stop_timeout=TIMEOUT)
    runner = environment.create_local_runner()
    try:
        runner.start(1, spawn_rate=1)
        gevent.sleep(seconds)
    finally:
        runner.quit()


def load_stage(
    host: str,
    container: str,
    output: Path,
    users: int,
    seconds: int,
    user_class: type[LocationUser],
) -> None:
    environment = Environment(user_classes=[user_class], host=host, stop_timeout=TIMEOUT)
    runner = environment.create_local_runner()
    rss = partial(process_rss, container)
    readings = []
    try:
        runner.start(users, spawn_rate=users)
        gevent.sleep(SETTLE_SECONDS)
        if runner.user_count != users:
            raise RuntimeError(f"Ожидалось {users} пользователей, запущено {runner.user_count}")
        environment.stats.reset_all()
        start = perf_counter()
        while (elapsed := perf_counter() - start) < seconds:
            try:
                sample = rss()
            except (subprocess.CalledProcessError, ValueError):
                sample = None
            readings.append((round(elapsed, 3), sample))
            gevent.sleep(max(0, min(RSS_INTERVAL, seconds - (perf_counter() - start))))
        duration = perf_counter() - start
        write_locust_stats(environment, output, users)
        csv_rows(output / f"u{users}_rss.csv", ("elapsed_s", "rss_kib"), readings)
        csv_rows(output / f"u{users}_window.csv", ("users", "duration_s"), [(users, round(duration, 3))])
        valid = [value for _, value in readings if value is not None]
        peak = f"{max(valid) / 1024:.1f} МиБ" if valid else "н/д"
        LOGGER.info(
            "%d пользователей, %.2f запроса в секунду, %d ошибок, пик RSS %s",
            users,
            environment.stats.total.num_requests / duration,
            environment.stats.total.num_failures,
            peak,
        )
        runner.stop()
    finally:
        runner.quit()


def main() -> None:
    parser = argparse.ArgumentParser(description="Снять показатели нагрузки и RSS одного процесса API")
    parser.add_argument("--target", default="http://127.0.0.1:18000")
    parser.add_argument("--container", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=STEP_SECONDS)
    parser.add_argument("--users", type=int, nargs="+", default=STAGES)
    parser.add_argument(
        "--traffic",
        choices=TRAFFIC_PROFILES,
        default="worst-case",
        help="пилот или смесь всех 42 пар",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--cold-memory", action="store_true")
    mode.add_argument("--cold-city", choices=CITIES)
    mode.add_argument(
        "--prime-all",
        action="store_true",
        help="загрузить 42 пары и снять RSS перед ступенями",
    )
    args = parser.parse_args()
    if args.seconds < 1 or min(args.users) < 1:
        parser.error("Время ступени и число пользователей должны быть положительными")
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    args.output.mkdir(parents=True, exist_ok=True)
    host = args.target.rstrip("/")
    if args.cold_memory or args.cold_city:
        cities = (args.cold_city,) if args.cold_city else CITIES
        cold_memory(host, args.container, args.output, cities)
        return
    user_class = TRAFFIC_PROFILES[args.traffic]
    for city in user_class.cities:
        address_sample(city)
    if args.prime_all:
        cold_memory(host, args.container, args.output, CITIES)
    check_routes(host, user_class)
    warm_up(host, WARM_SECONDS, user_class)
    for users in args.users:
        load_stage(host, args.container, args.output, users, args.seconds, user_class)


if __name__ == "__main__":
    main()
