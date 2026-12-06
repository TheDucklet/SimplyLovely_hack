import argparse
import csv
import json
import re
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from geostart.config import load_cities

ROOT = Path(__file__).resolve().parents[1]
RENT_DIR = ROOT / "research" / "rent"
OUTPUT_DIR = ROOT / "geostart-mockup-v6" / "data"
MOSCOW_OFFERS = RENT_DIR / "moscow_offers_2026-12-01.csv"
LISTING_COUNT = re.compile(r"\b(\d+)\s+объявлен", re.IGNORECASE)
SEARCH_TIMEOUT_SECONDS = 10


def read_rows(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def district_snapshot(row: dict[str, str]) -> dict[str, object]:
    count = LISTING_COUNT.search(row["note"])
    return {
        "type": row["zone_type"],
        "p10": float(row["rent_rub_m2_month_p10"]),
        "p50": float(row["rent_rub_m2_month_p50"]),
        "p90": float(row["rent_rub_m2_month_p90"]),
        "count": int(count[1]) if count else None,
        "date": row["date"],
        "note": row["note"],
        "source": row["source"],
    }


def address_key(address: str) -> str:
    cityless = re.sub(r"^(г\.?\s+)?Москва\s*,\s*", "", address, flags=re.IGNORECASE)
    return re.sub(r"[^\w/]", "", cityless.casefold().replace("ё", "е"))


def search_coordinates(api_url: str, address: str) -> tuple[float, float] | None:
    query = urlencode({"city": "moscow", "q": address})
    with urlopen(f"{api_url}/api/v1/search?{query}", timeout=SEARCH_TIMEOUT_SECONDS) as response:
        matches = json.load(response)
    key = address_key(address)
    for match in matches:
        if address_key(match["address"]) == key:
            return float(match["lat"]), float(match["lon"])
    return None


def moscow_offers(api_url: str, skipped: list[str]) -> list[dict[str, object]]:
    offers = []
    for row in read_rows(MOSCOW_OFFERS):
        point = (
            (float(row["lat"]), float(row["lon"]))
            if row["lat"] and row["lon"]
            else search_coordinates(api_url, row["address"])
        )
        if point is None:
            skipped.append(row["address"])
            continue
        offers.append(
            {
                "address": row["address"],
                "lat": point[0],
                "lon": point[1],
                "area": float(row["area_m2"]),
                "rate": float(row["rent_rub_m2_month"]),
                "date": row["collected_at"],
                "url": row["url"],
            }
        )
    return offers


def main() -> None:
    parser = argparse.ArgumentParser(description="Собрать снимки районных ставок и предложений аренды")
    parser.add_argument("--api-url", default="http://127.0.0.1:8080")
    args = parser.parse_args()
    skipped: list[str] = []
    offers = moscow_offers(args.api_url.rstrip("/"), skipped) if MOSCOW_OFFERS.is_file() else []
    print(json.dumps({"moscow_offers": len(offers), "unmatched_addresses": skipped}, ensure_ascii=False))
    for city in load_cities():
        districts = {row["zone"]: district_snapshot(row) for row in read_rows(RENT_DIR / f"{city.code}.csv")}
        snapshot = {"districts": districts, "offers": offers if city.code == "moscow" else []}
        serialized = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
        (OUTPUT_DIR / f"rent-{city.code}.js").write_text(f"export default {serialized};\n", encoding="utf-8")


if __name__ == "__main__":
    main()
