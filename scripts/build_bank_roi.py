"""Экономика внедрения ГеоСтарта в ВТБ: расчёт и книга Excel с формулами.

Ячейки книги повторяют спецификацию `docs/product/bank_roi_tables.md`. Python считает ту же
модель независимо от формул, а флаг `--check` пересчитывает книгу в LibreOffice и сверяет
каждое итоговое значение с расчётом Python.

    uv run python scripts/build_bank_roi.py --check --numbers .team/out/e1/slide_numbers.md
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "docs" / "product" / "bank_roi.xlsx"
SCENARIOS = ("Осторожный", "Базовый", "Оптимистичный")
BASE = 1
YEARS = 3
SENSITIVITY_STEP = 0.2
TOLERANCE_RUB = 1.0
TOLERANCE_SHARE = 1e-6
ASSUMPTION = "Допущение от 26.11.2026"

# Лист «Ввод»: строка, показатель, значения B (и C, D для сценариев), источник.
INPUTS: list[tuple[int, str, tuple[float | str, ...], str]] = [
    (2, "Сценарий", SCENARIOS, "Названия сценариев"),
    (3, "Первый год эксплуатации", (2027,), "Допущение, запуск после внедрения"),
    (4, "Клиенты ВТБ в сегменте СМБ, справочно", (1_800_000,), "Отчёт ВТБ для акционера, 31.12.2025"),
    (5, "Ключевая ставка", (0.14,), "Банк России, 26.11.2026"),
    (6, "Надбавка к ставке дисконтирования", (0.03,), "Допущение, запас на риск проекта"),
    (7, "Ставка дисконтирования для ВТБ", ("=B5+B6",), "Расчёт"),
    (8, "Контроль, новый активный РКО", (0.03,), ASSUMPTION),
    (9, "Контроль, активный эквайринг", (0.02,), ASSUMPTION),
    (10, "Контроль, выданный кредит", (0.005,), ASSUMPTION),
    (11, "Прирост конверсии в РКО, п. п.", (0.01, 0.025, 0.04), ASSUMPTION),
    (12, "Прирост конверсии в эквайринг, п. п.", (0.006, 0.016, 0.029), ASSUMPTION),
    (13, "Прирост конверсии в кредит, п. п.", (0.0015, 0.004, 0.007), ASSUMPTION),
    (14, "Снижение годовой доли потерь, п. п.", (0.005, 0.01, 0.015), ASSUMPTION),
    (15, "Доля заявок с проверкой бизнес-плана", (0.03,), ASSUMPTION),
    (16, "Доля эффекта в год подключения", (0.5,), "Допущение, равномерные подключения"),
    (17, "Месяцев в году", (12,), "Календарь"),
    (18, "Коэффициент полной стоимости труда", (1.3,), "Допущение, взносы и накладные расходы"),
    (19, "Плата за пакет РКО, ₽/мес.", (612,), "Тарифы РКО ВТБ, просмотр 26.11.2026"),
    (20, "Прямые расходы на РКО за год", (1800,), ASSUMPTION),
    (21, "Карточный оборот точки через ВТБ за год", (1_800_000,), ASSUMPTION),
    (22, "Валовая ставка эквайринга", (0.013,), "Торговый эквайринг ВТБ, просмотр 26.11.2026"),
    (23, "Прямые расходы эквайринга в доле оборота", (0.008,), ASSUMPTION),
    (24, "Средний остаток кредита за 12 месяцев", (900_000,), ASSUMPTION),
    (25, "Валовая ставка кредита", (0.26,), "Скриншот калькулятора ВТБ, проверено 05.12.2026"),
    (26, "Надбавка к ключевой ставке для фондирования", (0.02,), ASSUMPTION),
    (27, "Ожидаемые потери новых выдач в доле остатка", (0.04,), ASSUMPTION),
    (28, "Прочие прямые расходы по кредиту в доле остатка", (0.005,), ASSUMPTION),
    (
        29,
        "Оклад кредитного аналитика, ₽/мес.",
        (200_000,),
        "hh.ru, ведущий кредитный аналитик ММБ, 26.11.2026",
    ),
    (30, "Продуктивные часы специалиста в месяц", (140,), ASSUMPTION),
    (31, "Часов на заявку вручную", (2.0,), "Допущение до интервью P10"),
    (32, "Часов на заявку с ГеоСтартом", (0.8,), "Допущение до интервью P10"),
    (33, "Доля высвобождённых часов в денежной экономии", (0.0,), "Допущение, сокращение не подтверждено"),
    (34, "Завершившие расчёт, 2027", (15_000,), ASSUMPTION),
    (35, "Завершившие расчёт, 2028", (40_000,), ASSUMPTION),
    (36, "Завершившие расчёт, 2029", (75_000,), ASSUMPTION),
    (37, "Доля просрочки по кредитам МСП, справочно", (0.041,), "Банк России, 01.10.2026"),
    (38, "Ставка фондирования кредита", ("=B5+B26",), "Расчёт"),
    (39, "Валовой доход нового РКО за 12 месяцев", ("=B19*B17",), "Расчёт"),
    (40, "Вклад нового РКО за 12 месяцев", ("=B39-B20",), "Расчёт"),
    (41, "Валовой доход эквайринга за 12 месяцев", ("=B21*B22",), "Расчёт"),
    (42, "Вклад эквайринга за 12 месяцев", ("=B41-B21*B23",), "Расчёт"),
    (43, "Валовой доход кредита за 12 месяцев", ("=B24*B25",), "Расчёт"),
    (44, "Вклад кредита за 12 месяцев", ("=B43-B24*(B38+B27+B28)",), "Расчёт"),
    (45, "Полная стоимость часа аналитика", ("=B29*B18/B30",), "Расчёт"),
    (46, "Доля продуктового эффекта при покупке только слоёв", (0.0,), "Допущение, эффект не измерен"),
]

# Лист «Затраты»: оклад, ставка на внедрении, ставка в работе.
ROLES = [
    (4, "Системный аналитик, интеграция в кабинет", 220_000, 1.0, 0.35),
    (5, "Разработчики, серверная часть и интерфейс", 280_000, 2.0, 0.75),
    (6, "Инженер геоданных", 240_000, 1.0, 0.35),
    (7, "Инженер тестирования", 190_000, 1.0, 0.25),
    (8, "DevOps", 250_000, 0.5, 0.25),
    (9, "Специалист по информационной безопасности", 250_000, 0.25, 0.1),
]
UNITS = [
    (10, "Виртуальные серверы в контуре", 3, 240_000, 120_000),
    (11, "Хранилище, ТБ", 1, 120_000, 120_000),
]
TEAM_MONTHS = 5
DATA_RIGHTS = 720_000
NORMS_UPDATE = 960_000
LEGAL = (360_000, 180_000)
LAYERS = (1_000_000, 350_000)


def value(row: int, column: int = 0) -> float:
    for number, _, values, _ in INPUTS:
        if number == row:
            item = values[column]
            if isinstance(item, str):
                raise ValueError(f"Ввод!{row} содержит формулу")
            return float(item)
    raise KeyError(row)


@dataclass(frozen=True)
class Effects:
    product: list[float]
    losses: list[float]
    savings: list[float]

    @property
    def total(self) -> list[float]:
        return [a + b + c for a, b, c in zip(self.product, self.losses, self.savings, strict=True)]


@dataclass(frozen=True)
class Model:
    rate: float
    launch: float
    annual: float
    applications: list[float]
    hour_cost: float
    effects: list[Effects]

    def flows(self, scenario: int) -> list[float]:
        return [-self.launch, *(effect - self.annual for effect in self.effects[scenario].total)]


def npv(rate: float, flows: list[float]) -> float:
    return sum(flow / (1 + rate) ** year for year, flow in enumerate(flows))


def irr(flows: list[float]) -> float | None:
    if sum(flows) <= 0:
        return None
    low, high = -0.99, 10.0
    if npv(low, flows) * npv(high, flows) > 0:
        return None
    for _ in range(200):
        middle = (low + high) / 2
        if npv(low, flows) * npv(middle, flows) <= 0:
            high = middle
        else:
            low = middle
    return (low + high) / 2


def payback(flows: list[float]) -> float | None:
    cumulative = flows[0]
    for year, flow in enumerate(flows[1:]):
        if cumulative + flow >= 0:
            return year + (-cumulative / flow if cumulative < 0 else 0.0)
        cumulative += flow
    return None


def build_model() -> Model:
    rate = value(5) + value(6)
    labour = value(18)
    launch = sum(salary * start * TEAM_MONTHS * labour for _, _, salary, start, _ in ROLES)
    launch += sum(count * start for _, _, count, start, _ in UNITS) + LEGAL[0]
    annual = sum(salary * run * value(17) * labour for _, _, salary, _, run in ROLES)
    annual += sum(count * run for _, _, count, _, run in UNITS) + DATA_RIGHTS + NORMS_UPDATE + LEGAL[1]
    funding = value(5) + value(26)
    rko = value(19) * value(17) - value(20)
    acquiring = value(21) * value(22) - value(21) * value(23)
    credit = value(24) * value(25) - value(24) * (funding + value(27) + value(28))
    hour_cost = value(29) * labour / value(30)
    reach = [value(34), value(35), value(36)]
    share = value(16)
    weighted = [reach[0] * share] + [reach[y] * share + reach[y - 1] * (1 - share) for y in range(1, YEARS)]
    applications = [users * value(15) for users in reach]
    saving = (value(31) - value(32)) * hour_cost * value(33)
    effects = []
    for s in range(len(SCENARIOS)):
        per_user = value(11, s) * rko + value(12, s) * acquiring + value(13, s) * credit
        loss = value(10) * value(24) * value(14, s)
        effects.append(
            Effects(
                product=[users * per_user for users in weighted],
                losses=[users * loss for users in weighted],
                savings=[count * saving for count in applications],
            )
        )
    return Model(rate, launch, annual, applications, hour_cost, effects)


def present(rate: float, flows: list[float]) -> float:
    return npv(rate, [0.0, *flows])


@dataclass(frozen=True)
class Summary:
    flows: list[float]
    npv: float
    irr: float | None
    roi: float
    payback: float | None
    threshold: float


def summarize(model: Model, scenario: int) -> Summary:
    flows = model.flows(scenario)
    costs = model.launch + present(model.rate, [model.annual] * YEARS)
    effect = present(model.rate, model.effects[scenario].total)
    return Summary(
        flows=flows,
        npv=npv(model.rate, flows),
        irr=irr(flows),
        roi=sum(flows) / (model.launch + YEARS * model.annual),
        payback=payback(flows),
        threshold=costs / effect,
    )


@dataclass(frozen=True)
class Factor:
    name: str
    low: float
    base: float
    high: float
    threshold: float | None
    threshold_text: str


def sensitivity(model: Model) -> list[Factor]:
    r = model.rate
    effects = model.effects[BASE]
    product = present(r, effects.product)
    losses = present(r, effects.losses)
    running = present(r, [model.annual] * YEARS)
    launch = model.launch
    base = product + losses - launch - running
    step = SENSITIVITY_STEP
    effect = product + losses
    flows = model.flows(BASE)
    full_saving = present(
        r, [count * (value(31) - value(32)) * model.hour_cost for count in model.applications]
    )
    return [
        Factor(
            "Охват",
            base - effect * step,
            base,
            base + effect * step,
            (launch + running) / effect,
            "множитель охвата",
        ),
        Factor(
            "Прирост конверсии",
            base - product * step,
            base,
            base + product * step,
            (launch + running - losses) / product,
            "множитель прироста конверсии",
        ),
        Factor(
            "Снижение потерь",
            base - losses * step,
            base,
            base + losses * step,
            (launch + running - product) / losses,
            "множитель снижения потерь",
        ),
        Factor(
            "Затраты на внедрение",
            base + launch * step,
            base,
            base - launch * step,
            (effect - running) / launch,
            "множитель затрат на внедрение",
        ),
        Factor(
            "Годовые затраты",
            base + running * step,
            base,
            base - running * step,
            (effect - launch) / running,
            "множитель годовых затрат",
        ),
        Factor(
            "Ставка дисконтирования",
            npv(r * (1 - step), flows),
            base,
            npv(r * (1 + step), flows),
            irr(flows),
            "ставка, при которой NPV = 0",
        ),
        Factor(
            "Доля высвобождённого времени в экономии",
            base,
            base,
            base + full_saving * step,
            -base / full_saving if base < 0 else 0.0,
            "доля, при которой NPV = 0",
        ),
    ]


def money(amount: float) -> str:
    return f"{amount / 1e6:,.2f}".replace(",", " ").replace(".", ",").replace("-", "−")


def share(amount: float | None, digits: int = 1) -> str:
    if amount is None:
        return "нет"
    return f"{amount * 100:.{digits}f}%".replace(".", ",").replace("-", "−")


def years(amount: float | None) -> str:
    return "за 3 года нет" if amount is None else f"{amount:.2f} года".replace(".", ",")


# Книга Excel


def header(sheet, *titles: str) -> None:
    sheet.append(list(titles))
    for cell in sheet[1]:
        cell.font = Font(bold=True)


def write_inputs(book: Workbook) -> None:
    sheet = book.active
    sheet.title = "Ввод"
    header(sheet, "Показатель", "Значение", "", "", "Источник")
    for row, label, values, source in INPUTS:
        sheet.cell(row, 1, label)
        for offset, item in enumerate(values):
            sheet.cell(row, 2 + offset, item)
        sheet.cell(row, 5, source)
    sheet.column_dimensions["A"].width = 52
    sheet.column_dimensions["E"].width = 48


def write_costs(book: Workbook) -> None:
    sheet = book.create_sheet("Затраты")
    header(
        sheet,
        "Статья",
        "Внедрение",
        "Год работы",
        "Оклад или количество",
        "Внедрение, ставка или цена",
        "Работа, ставка или цена",
    )
    sheet["A3"], sheet["B3"] = "Месяцев работы команды до запуска", TEAM_MONTHS
    for row, label, salary, start, run in ROLES:
        sheet.cell(row, 1, label)
        sheet.cell(row, 2, f"=D{row}*E{row}*$B$3*Ввод!$B$18")
        sheet.cell(row, 3, f"=D{row}*F{row}*Ввод!$B$17*Ввод!$B$18")
        sheet.cell(row, 4, salary)
        sheet.cell(row, 5, start)
        sheet.cell(row, 6, run)
    for row, label, count, start, run in UNITS:
        sheet.cell(row, 1, label)
        sheet.cell(row, 2, f"=D{row}*E{row}")
        sheet.cell(row, 3, f"=D{row}*F{row}")
        sheet.cell(row, 4, count)
        sheet.cell(row, 5, start)
        sheet.cell(row, 6, run)
    sheet["A12"], sheet["C12"] = "Годовые права на данные и выгрузки слоёв", DATA_RIGHTS
    sheet["A13"], sheet["C13"] = "Годовое обновление нормативов ниш", NORMS_UPDATE
    sheet["A14"], sheet["B14"], sheet["C14"] = "Юридическое сопровождение", *LEGAL
    sheet["A15"], sheet["B15"], sheet["C15"] = "Всего на запуск и в год", "=SUM(B4:B14)", "=SUM(C4:C14)"
    sheet["A16"], sheet["B16"], sheet["C16"] = "Вариант с геослоями, вывод и сопровождение", *LAYERS
    sheet.column_dimensions["A"].width = 46


EFFECT_ROWS = {
    4: ("Завершившие расчёт", "=INDEX(Ввод!$B$34:$B$36,{c}3-Ввод!$B$3+1)"),
    5: (
        "Пользователи в пересчёте на полный год",
        "={c}4*Ввод!$B$16+IF({c}3=Ввод!$B$3,0,{p}4*(1-Ввод!$B$16))",
    ),
    6: ("Конверсия в РКО", "=Ввод!$B$8+INDEX(Ввод!$B$11:$D$11,1,MATCH({c}$2,Ввод!$B$2:$D$2,0))"),
    7: ("Конверсия в эквайринг", "=Ввод!$B$9+INDEX(Ввод!$B$12:$D$12,1,MATCH({c}$2,Ввод!$B$2:$D$2,0))"),
    8: ("Конверсия в выдачу кредита", "=Ввод!$B$10+INDEX(Ввод!$B$13:$D$13,1,MATCH({c}$2,Ввод!$B$2:$D$2,0))"),
    9: ("Активные счета новой когорты", "={c}4*{c}6"),
    10: ("Подключения эквайринга новой когорты", "={c}4*{c}7"),
    11: ("Выданные кредиты новой когорты", "={c}4*{c}8"),
    12: ("Дополнительный вклад РКО", "={c}5*({c}6-Ввод!$B$8)*Ввод!$B$40"),
    13: ("Дополнительный вклад эквайринга", "={c}5*({c}7-Ввод!$B$9)*Ввод!$B$42"),
    14: ("Дополнительный вклад кредита", "={c}5*({c}8-Ввод!$B$10)*Ввод!$B$44"),
    15: (
        "Предотвращённые кредитные потери",
        "={c}5*Ввод!$B$10*Ввод!$B$24*INDEX(Ввод!$B$14:$D$14,1,MATCH({c}$2,Ввод!$B$2:$D$2,0))",
    ),
    16: ("Заявки с проверкой бизнес-плана", "={c}4*Ввод!$B$15"),
    17: ("Денежная экономия на проверках", "={c}16*(Ввод!$B$31-Ввод!$B$32)*Ввод!$B$45*Ввод!$B$33"),
    18: ("Денежный эффект", "=SUM({c}12:{c}15)+{c}17"),
    19: ("Денежный поток до налога на прибыль", "={c}18-Затраты!$C$15"),
    20: ("Проверка, заявки минус выдачи", "={c}16-{c}11"),
}


def write_effect(book: Workbook) -> None:
    sheet = book.create_sheet("Эффект")
    sheet["A1"] = "B:D осторожный, E:G базовый, H:J оптимистичный"
    sheet["A2"], sheet["A3"] = "Сценарий", "Год"
    for s in range(len(SCENARIOS)):
        for y in range(YEARS):
            column = 2 + s * YEARS + y
            sheet.cell(2, column, f"=Ввод!${get_column_letter(2 + s)}$2")
            sheet.cell(3, column, "=Ввод!$B$3" + (f"+{y}" if y else ""))
            letter = get_column_letter(column)
            previous = get_column_letter(column - 1)
            for row, (label, formula) in EFFECT_ROWS.items():
                sheet.cell(row, 1, label)
                sheet.cell(row, column, formula.format(c=letter, p=previous))
    sheet.column_dimensions["A"].width = 42


SUMMARY_ROWS = {
    2: ("Сценарий", "=Ввод!{c}2"),
    3: ("t0, внедрение", "=-Затраты!$B$15"),
    4: ("Поток 1-го года", "=INDEX(Эффект!$B$19:$J$19,1,(COLUMN()-COLUMN($B$3))*3+1)"),
    5: ("Поток 2-го года", "=INDEX(Эффект!$B$19:$J$19,1,(COLUMN()-COLUMN($B$3))*3+2)"),
    6: ("Поток 3-го года", "=INDEX(Эффект!$B$19:$J$19,1,(COLUMN()-COLUMN($B$3))*3+3)"),
    7: ("NPV", "={c}3+NPV(Ввод!$B$7,{c}4:{c}6)"),
    8: ("ROI за весь срок", "=SUM({c}3:{c}6)/(Затраты!$B$15+ROWS({c}4:{c}6)*Затраты!$C$15)"),
    9: ("Накопленный поток, конец 1-го года", "=SUM({c}3:{c}4)"),
    10: ("Накопленный поток, конец 2-го года", "=SUM({c}3:{c}5)"),
    11: ("Накопленный поток, конец 3-го года", "=SUM({c}3:{c}6)"),
    12: (
        "Простой срок окупаемости, лет",
        '=IF({c}9>=0,-{c}3/{c}4,IF({c}10>=0,1-{c}9/{c}5,IF({c}11>=0,2-{c}10/{c}6,"За 3 года нет")))',
    ),
    13: ("Множитель общего эффекта для NPV = 0", '=IF({c}15>0,{c}14/{c}15,"Нет положительного эффекта")'),
    14: ("Приведённые затраты", "=-{c}3+NPV(Ввод!$B$7,Затраты!$C$15,Затраты!$C$15,Затраты!$C$15)"),
    15: ("Приведённый эффект", "={c}7+{c}14"),
    16: ("IRR, если проект возвращает вложения", '=IF(SUM({c}3:{c}6)>0,IFERROR(IRR({c}3:{c}6),"нет"),"нет")'),
}


def write_summary(book: Workbook) -> None:
    sheet = book.create_sheet("Итоги")
    header(sheet, "Показатель", *SCENARIOS)
    for s in range(len(SCENARIOS)):
        letter = get_column_letter(2 + s)
        for row, (label, formula) in SUMMARY_ROWS.items():
            sheet.cell(row, 1, label)
            sheet.cell(row, 2 + s, formula.format(c=letter))
    sheet.column_dimensions["A"].width = 40


def write_alternatives(book: Workbook) -> None:
    sheet = book.create_sheet("Альтернативы")
    sheet["A1"] = "B:D – годы базового сценария"
    rows = {
        3: ("Год", "=Эффект!{e}3"),
        4: ("Заявки на проверку", "=Эффект!{e}16"),
        5: ("Ручная проверка, часов", "={c}4*Ввод!$B$31"),
        6: ("Ручная проверка, ₽", "={c}5*Ввод!$B$45"),
        7: ("Проверка с ГеоСтартом, часов", "={c}4*Ввод!$B$32"),
        8: ("Проверка с ГеоСтартом, ₽", "={c}7*Ввод!$B$45"),
        9: ("Стоимость высвобождённых часов", "={c}6-{c}8"),
        10: ("Вклад продуктов при покупке слоёв", "=SUM(Эффект!{e}12:{e}14)*Ввод!$B$46"),
        11: ("Поток покупки слоёв к ручной проверке", "={c}10-Затраты!$C$12-Затраты!$C$16"),
    }
    for y in range(YEARS):
        column = get_column_letter(2 + y)
        effect = get_column_letter(2 + BASE * YEARS + y)
        for row, (label, formula) in rows.items():
            sheet.cell(row, 1, label)
            sheet[f"{column}{row}"] = formula.format(c=column, e=effect)
    sheet["A12"], sheet["B12"] = "t0 для покупки слоёв", "=-Затраты!B16"
    sheet["A13"], sheet["B13"] = "NPV покупки слоёв", "=B12+NPV(Ввод!B7,B11:D11)"
    sheet["A14"], sheet["B14"] = (
        "Слои с внедрением за весь срок",
        "=-B12+COLUMNS(B11:D11)*(Затраты!C12+Затраты!C16)",
    )
    sheet["A15"], sheet["B15"] = "Ручные проверки за весь срок", "=SUM(B6:D6)"
    sheet["A16"], sheet["B16"] = "Проверки с ГеоСтартом за весь срок", "=SUM(B8:D8)"
    sheet["A17"], sheet["B17"] = "Разница NPV базового ГеоСтарта и покупки слоёв", "=Итоги!C7-B13"
    sheet.column_dimensions["A"].width = 46


def write_sensitivity(book: Workbook) -> None:
    sheet = book.create_sheet("Чувствительность")
    header(
        sheet,
        "Допущение базового сценария",
        "−20%, NPV",
        "База, NPV",
        "+20%, NPV",
        "Порог для NPV = 0",
        "Что означает порог",
    )
    helpers = {
        11: (
            "Приведённый вклад продуктов",
            "=NPV(Ввод!$B$7,Эффект!E12:G12)+NPV(Ввод!$B$7,Эффект!E13:G13)+NPV(Ввод!$B$7,Эффект!E14:G14)",
        ),
        12: ("Приведённые предотвращённые потери", "=NPV(Ввод!$B$7,Эффект!E15:G15)"),
        13: ("Затраты на внедрение", "=Затраты!$B$15"),
        14: ("Приведённые годовые затраты", "=NPV(Ввод!$B$7,Затраты!$C$15,Затраты!$C$15,Затраты!$C$15)"),
        15: ("Приведённая стоимость высвобождённых часов", "=NPV(Ввод!$B$7,Альтернативы!B9:D9)"),
        16: ("NPV базового сценария", "=B11+B12-B13-B14"),
    }
    for row, (label, formula) in helpers.items():
        sheet.cell(row, 1, label)
        sheet.cell(row, 2, formula)
    k = SENSITIVITY_STEP
    rows = [
        (
            "Охват",
            f"=(B11+B12)*{1 - k}-B13-B14",
            f"=(B11+B12)*{1 + k}-B13-B14",
            "=(B13+B14)/(B11+B12)",
            "множитель охвата",
        ),
        (
            "Прирост конверсии",
            f"=B16-B11*{k}",
            f"=B16+B11*{k}",
            "=(B13+B14-B12)/B11",
            "множитель прироста конверсии",
        ),
        (
            "Снижение потерь",
            f"=B16-B12*{k}",
            f"=B16+B12*{k}",
            "=(B13+B14-B11)/B12",
            "множитель снижения потерь",
        ),
        (
            "Затраты на внедрение",
            f"=B16+B13*{k}",
            f"=B16-B13*{k}",
            "=(B11+B12-B14)/B13",
            "множитель затрат на внедрение",
        ),
        (
            "Годовые затраты",
            f"=B16+B14*{k}",
            f"=B16-B14*{k}",
            "=(B11+B12-B13)/B14",
            "множитель годовых затрат",
        ),
        (
            "Ставка дисконтирования",
            f"=Итоги!C3+NPV(Ввод!$B$7*{1 - k},Итоги!C4:C6)",
            f"=Итоги!C3+NPV(Ввод!$B$7*{1 + k},Итоги!C4:C6)",
            "=Итоги!C16",
            "ставка, при которой NPV = 0",
        ),
        (
            "Доля высвобождённого времени в экономии",
            "=B16",
            f"=B16+B15*{k}",
            "=IF(B16<0,-B16/B15,0)",
            "доля, при которой NPV = 0",
        ),
    ]
    for offset, (name, low, high, threshold, meaning) in enumerate(rows, 2):
        sheet.cell(offset, 1, name)
        sheet.cell(offset, 2, low)
        sheet.cell(offset, 3, "=$B$16")
        sheet.cell(offset, 4, high)
        sheet.cell(offset, 5, threshold)
        sheet.cell(offset, 6, meaning)
    sheet["A10"] = "Слагаемые NPV базового сценария"
    sheet["A10"].font = Font(bold=True)
    sheet.column_dimensions["A"].width = 44
    sheet.column_dimensions["F"].width = 32


def build_workbook(path: Path) -> None:
    book = Workbook()
    write_inputs(book)
    write_costs(book)
    write_effect(book)
    write_summary(book)
    write_alternatives(book)
    write_sensitivity(book)
    path.parent.mkdir(parents=True, exist_ok=True)
    book.save(path)


# Сверка с LibreOffice


def recalculated(path: Path) -> Path:
    office = shutil.which("soffice") or shutil.which("soffice.exe")
    default = Path("C:/Program Files/LibreOffice/program/soffice.exe")
    if office is None and default.exists():
        office = str(default)
    if office is None:
        raise SystemExit("LibreOffice не найден, сверка невозможна")
    target = Path(tempfile.mkdtemp())
    subprocess.run(
        [office, "--headless", "--calc", "--convert-to", "xlsx", "--outdir", str(target), str(path)],
        check=True,
        capture_output=True,
        timeout=180,
    )
    return target / path.name


def check(path: Path, model: Model) -> list[str]:
    book = load_workbook(recalculated(path), data_only=True)
    summary, sens = book["Итоги"], book["Чувствительность"]
    problems = []

    def compare(where: str, actual: object, expected: float | None, tolerance: float) -> None:
        if expected is None:
            ok = actual in ("нет", "За 3 года нет")
        else:
            ok = isinstance(actual, int | float) and abs(actual - expected) <= tolerance
        if not ok:
            problems.append(f"{where}: книга {actual!r}, Python {expected!r}")

    for s in range(len(SCENARIOS)):
        column = get_column_letter(2 + s)
        result = summarize(model, s)
        for row, flow in zip((3, 4, 5, 6), result.flows, strict=True):
            compare(f"Итоги!{column}{row}", summary[f"{column}{row}"].value, flow, TOLERANCE_RUB)
        compare(f"Итоги!{column}7", summary[f"{column}7"].value, result.npv, TOLERANCE_RUB)
        compare(f"Итоги!{column}8", summary[f"{column}8"].value, result.roi, TOLERANCE_SHARE)
        compare(f"Итоги!{column}12", summary[f"{column}12"].value, result.payback, TOLERANCE_SHARE)
        compare(f"Итоги!{column}13", summary[f"{column}13"].value, result.threshold, TOLERANCE_SHARE)
        compare(f"Итоги!{column}16", summary[f"{column}16"].value, result.irr, 1e-4)
    for offset, factor in enumerate(sensitivity(model), 2):
        compare(f"Чувствительность!B{offset}", sens[f"B{offset}"].value, factor.low, TOLERANCE_RUB)
        compare(f"Чувствительность!D{offset}", sens[f"D{offset}"].value, factor.high, TOLERANCE_RUB)
        compare(f"Чувствительность!E{offset}", sens[f"E{offset}"].value, factor.threshold, 1e-4)
    for sheet in book:
        for row in sheet.iter_rows():
            for cell in row:
                if isinstance(cell.value, str) and cell.value.startswith("#"):
                    problems.append(f"{sheet.title}!{cell.coordinate}: ошибка {cell.value}")
    return problems


# Отчёт


def report(model: Model) -> str:
    lines = [
        "| Сценарий | Внедрение | 2027 | 2028 | 2029 | NPV | IRR | ROI | Окупаемость | Порог эффекта |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |",
    ]
    for s, name in enumerate(SCENARIOS):
        r = summarize(model, s)
        flows = " | ".join(money(flow) for flow in r.flows)
        lines.append(
            f"| {name} | {flows} | {money(r.npv)} | {share(r.irr)} | {share(r.roi)} | {years(r.payback)} "
            f"| {share(r.threshold - 1, 2)} |"
        )
    lines += [
        "",
        "| Допущение базового сценария | −20%, NPV | +20%, NPV | Порог для NPV = 0 |",
        "| --- | ---: | ---: | --- |",
    ]
    for f in sensitivity(model):
        threshold = (
            share(f.threshold)
            if f.name.startswith(("Ставка", "Доля"))
            else f"{f.threshold:.3f}".replace(".", ",")
        )
        lines.append(f"| {f.name} | {money(f.low)} | {money(f.high)} | {threshold}, {f.threshold_text} |")
    lines += [
        "",
        f"Вложения {money(model.launch)} млн ₽, год работы {money(model.annual)} млн ₽, "
        f"ставка {share(model.rate)}.",
    ]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--check", action="store_true", help="пересчитать книгу в LibreOffice и сверить")
    parser.add_argument("--numbers", type=Path, help="куда записать таблицы для слайда")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    model = build_model()
    build_workbook(args.output)
    text = report(model)
    print(text)
    if args.numbers:
        args.numbers.parent.mkdir(parents=True, exist_ok=True)
        args.numbers.write_text(
            f"# Экономика ГеоСтарта для ВТБ, числа для слайда\n\n{text}\n", encoding="utf-8"
        )
    if args.check:
        problems = check(args.output, model)
        if problems:
            print("\nКнига расходится с расчётом Python:", *problems, sep="\n")
            raise SystemExit(1)
        print("\nКнига после пересчёта в LibreOffice совпадает с расчётом Python")


if __name__ == "__main__":
    main()
