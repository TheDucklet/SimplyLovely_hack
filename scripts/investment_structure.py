"""Проверка структуры стартовых вложений по городам и нишам (S3-М6).

Скрипт считает вложения при выручке по ориентиру города и печатает таблицу
Markdown: оборудование и ремонт, обеспечительный платёж, оборотный запас и
доля каждой части. В столбце «Замечания» отмечены статьи без источника и
возможный двойной учёт, когда в капитальных затратах уже есть товарный запас
или обеспечительный платёж.
"""

from functools import cache

import yaml

from geostart.config import load_cities, load_niches
from geostart.economics.service import calculate, load_context
from geostart.schemas_v2 import EconomicsRequest
from geostart.settings import research_dir

STOCK_WORDS = ("запас", "закуп")
DEPOSIT_WORDS = ("обеспечительный",)
START_YEAR = 2027
START_MONTH = 1


def thousands(value: float) -> str:
    return f"{round(value / 1000):,}".replace(",", " ")


def percent(part: float, total: float) -> str:
    return f"{part / total * 100:.0f}%" if total else "–"


@cache
def base_capex(niche: str) -> dict:
    """Базовое значение по России, городские строки содержат только региональную поправку."""
    path = research_dir() / "niche_params" / f"{niche}.yaml"
    return yaml.safe_load(path.read_text(encoding="utf-8"))["capex_rub"]


def remarks(context, investment) -> list[str]:
    capex = base_capex(context.niche)
    note = str(capex.get("note") or "").lower()
    niche = context.norms.niche(context.niche)
    found = []
    if capex.get("source") is None:
        found.append("базовые вложения без источника")
    if niche.capex.source is None:
        found.append("доли статей без источника")
    if any(word in note for word in STOCK_WORDS) and investment["working_capital"] > 0:
        found.append("запас учтён и в капзатратах, и в оборотном запасе")
    if any(word in note for word in DEPOSIT_WORDS) and investment["deposit"] > 0:
        found.append("обеспечительный платёж учтён дважды")
    if investment["working_capital"] > investment["capex"]:
        found.append("оборотный запас больше капзатрат")
    return found


def row(city: str, niche: str) -> str | None:
    context = load_context(city, niche)
    benchmark = context.parameters.get("benchmarks", {}).get("revenue_rub_month")
    if not benchmark:
        return None
    request = EconomicsRequest(
        city=city,
        niche=niche,
        demand={
            "source": "revenue",
            "revenue_month": {key: float(benchmark[key]) for key in ("p10", "p50", "p90")},
        },
        start_month=START_MONTH,
        start_year=START_YEAR,
    )
    inputs = calculate(request).inputs
    investment = {
        "capex": float(inputs.capex.mean()),
        "deposit": float(inputs.deposit.mean()),
        "working_capital": float(inputs.working_capital.mean()),
    }
    total = sum(investment.values())
    cells = [
        city,
        niche,
        thousands(float(benchmark["p50"])),
        thousands(investment["capex"]),
        thousands(investment["deposit"]),
        thousands(investment["working_capital"]),
        thousands(total),
        percent(investment["working_capital"], total),
        ", ".join(remarks(context, investment)) or "–",
    ]
    return "| " + " | ".join(cells) + " |"


def main() -> None:
    print(
        "| Город | Ниша | Ориентир выручки p50, тыс. ₽ | Капзатраты, тыс. ₽ | Обеспечительный платёж, тыс. ₽ "
        "| Оборотный запас, тыс. ₽ | Всего, тыс. ₽ | Доля оборотного запаса | Замечания |"
    )
    print("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |")
    for city in load_cities():
        for niche in load_niches():
            line = row(city.code, niche.code)
            if line:
                print(line)


if __name__ == "__main__":
    main()
