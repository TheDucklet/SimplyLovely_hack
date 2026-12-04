from dataclasses import dataclass

import numpy as np

from geostart.economics.engine import PAYBACK_HORIZONS, PlanSettings, ScenarioInputs, steady_year
from geostart.economics.norms import MONTHS_PER_YEAR
from geostart.economics.service import (
    MAX_COGS_SHARE,
    EconomicContext,
    load_context,
    loan_terms,
    regime_eligibility,
    sampled_costs,
    start_date,
)
from geostart.economics.taxes import LegalForm, PatentCost, Regime, patent_cost, tax_rules

LOAD_FIELDS = ("main_tax", "owner_tax", "vat", "contributions")
HORIZON_MONTHS = 36
HORIZON_YEARS = HORIZON_MONTHS // MONTHS_PER_YEAR


@dataclass(frozen=True)
class GridFinance:
    rent: np.ndarray
    payroll: np.ndarray
    cogs: np.ndarray
    taxes: np.ndarray
    other: np.ndarray
    total: np.ndarray
    profits: np.ndarray
    capex: np.ndarray
    contributions: np.ndarray
    usn_taxes: np.ndarray
    vat: np.ndarray
    investment: np.ndarray
    regimes: np.ndarray
    ramp_lag_months: float
    discount_monthly: float = 0.0

    def payback_months(self, *, discounted: bool = False) -> np.ndarray:
        """Срок окупаемости каждого сценария при прибыли установившегося года.

        Дисконтированный срок – число месяцев, за которое приведённая стоимость
        постоянной прибыли покрывает вложения. К обоим срокам добавляется
        отставание выхода на план.
        """
        months = np.full(self.profits.shape, np.inf)
        rate = self.discount_monthly
        if not discounted or rate <= 0:
            np.divide(self.investment, self.profits, out=months, where=self.profits > 0)
        else:
            ratio = np.full(self.profits.shape, np.inf)
            np.divide(self.investment * rate, self.profits, out=ratio, where=self.profits > 0)
            reachable = ratio < 1
            months[reachable] = -np.log1p(-ratio[reachable]) / np.log1p(rate)
        return months + self.ramp_lag_months

    def paid_share(self, horizon: int, *, discounted: bool = False) -> np.ndarray:
        return np.mean(self.payback_months(discounted=discounted) <= horizon, axis=0)

    def paid_shares(self) -> dict[int, tuple[np.ndarray, np.ndarray]]:
        return {
            horizon: (self.paid_share(horizon), self.paid_share(horizon, discounted=True))
            for horizon in PAYBACK_HORIZONS
        }

    def payback_p50(self) -> np.ndarray:
        months = self.payback_months()
        months[months > HORIZON_MONTHS] = np.inf
        result = np.median(months, axis=0)
        result[~np.isfinite(result)] = np.nan
        return result


def grid_patent(context: EconomicContext, area: np.ndarray, central: np.ndarray | None) -> PatentCost | None:
    hall_share = context.norms.niche(context.niche).value("hall_share_of_area")
    if central is None:
        return patent_cost(context.taxes, context.city, context.niche, area, hall_share, None)
    inside = patent_cost(context.taxes, context.city, context.niche, area, hall_share, True)
    outside = patent_cost(context.taxes, context.city, context.niche, area, hall_share, False)
    if inside is None or outside is None:
        return None
    return PatentCost(np.where(central, inside.annual, outside.annual), inside.description, inside.source)


def plan_settings(
    context: EconomicContext,
    regime: Regime,
    runs: int,
    patent: PatentCost | None,
    legal_form: LegalForm,
    year_offset: int = 0,
) -> PlanSettings:
    norms = context.norms
    niche_norms = norms.niche(context.niche)
    start = start_date(None, None)
    terms, _ = loan_terms(context, None, [])
    return PlanSettings(
        horizon=HORIZON_MONTHS,
        start_month=start.month,
        start_year=start.year + year_offset,
        ramp=niche_norms.series("ramp_up_share"),
        seasonality=niche_norms.series("seasonality"),
        revenue_growth=norms.value("inflation_annual"),
        rent_growth=norms.value("rent_indexation_annual"),
        wage_growth=norms.value("wage_growth_annual"),
        opex_growth=norms.value("opex_indexation_annual"),
        discount_rate=norms.discount_rate(),
        regime=regime,
        legal_form=legal_form,
        loan_amount=np.zeros(runs),
        loan_terms=terms,
        dscr_threshold=norms.value("dscr_threshold"),
        rules=tax_rules(context.taxes, context.niche, context.city),
        taxes=context.taxes,
        patent_annual=None if patent is None else patent.annual,
    )


def grid_finance(
    city: str,
    niche: str,
    revenues: np.ndarray,
    rent_rates: np.ndarray,
    central: np.ndarray | None = None,
    area_m2: float | None = None,
) -> GridFinance:
    context = load_context(city, niche)
    if context.salary is None:
        raise ValueError(f"Нет данных о зарплатах города {city}")
    runs, cells = revenues.shape
    costs = sampled_costs(context, runs, {"area_m2": area_m2})

    def per_run(values: np.ndarray) -> np.ndarray:
        return np.repeat(np.asarray(values, dtype=float), cells)

    def per_cell(values: np.ndarray) -> np.ndarray:
        return np.tile(np.asarray(values, dtype=float), runs)

    niche_norms = context.norms.niche(niche)
    revenue = np.asarray(revenues, dtype=float).ravel()
    area = per_run(costs["area_m2"])
    rates = per_cell(rent_rates)
    cogs_share = np.minimum(per_run(costs["cogs_share_of_revenue"]), MAX_COGS_SHARE)
    inputs = ScenarioInputs(
        revenue_steady=revenue,
        area_m2=area,
        rent_rate=rates,
        staff=per_run(costs["staff_count"]),
        cogs_share=cogs_share,
        other_opex=per_run(costs["other_opex_rub"]),
        capex=per_run(costs["capex_rub"]),
        deposit=niche_norms.value("security_deposit_months") * area * rates,
        working_capital=niche_norms.value("working_capital_cogs_months") * revenue * cogs_share,
        franchise_fee=np.zeros(runs * cells),
        salary=float(context.salary),
    )
    legal_form = LegalForm.IP
    patent = grid_patent(context, area, None if central is None else per_cell(central).astype(bool))
    rules = tax_rules(context.taxes, niche, city)
    start = start_date(None, None)
    results: dict[Regime, dict[str, np.ndarray]] = {}
    loads: dict[Regime, np.ndarray] = {}
    for regime in Regime:
        if regime_eligibility(regime, legal_form, patent, inputs.staff, rules, start) is not None:
            continue
        steady = steady_year(
            inputs, plan_settings(context, regime, runs * cells, patent, legal_form), revenue
        )
        results[regime] = {name: values.reshape(runs, cells) for name, values in steady.items()}
        load = sum(steady[name] for name in LOAD_FIELDS)
        for offset in range(1, HORIZON_YEARS):
            later = steady_year(
                inputs, plan_settings(context, regime, runs * cells, patent, legal_form, offset), revenue
            )
            load = load + sum(later[name] for name in LOAD_FIELDS)
        loads[regime] = np.median(load.reshape(runs, cells), axis=0)
    regimes = list(results)
    chosen = np.argmin(np.stack([loads[regime] for regime in regimes]), axis=0)

    def pick(name: str) -> np.ndarray:
        stacked = np.stack([results[regime][name] for regime in regimes])
        return np.take_along_axis(stacked, chosen[None, None, :].repeat(runs, axis=1), axis=0)[0]

    wages, contributions = pick("wages"), pick("contributions")
    main, owner, vat = pick("main_tax"), pick("owner_tax"), pick("vat")
    rent, cogs, other = pick("rent"), pick("cogs"), pick("other")
    taxes = main + owner + vat
    total = rent + wages + contributions + cogs + other + taxes
    return GridFinance(
        rent=rent,
        payroll=wages + contributions,
        cogs=cogs,
        taxes=taxes,
        other=other,
        total=total,
        profits=pick("profit"),
        capex=inputs.capex.reshape(runs, cells),
        contributions=contributions,
        usn_taxes=main + owner,
        vat=vat,
        investment=inputs.investment.reshape(runs, cells),
        regimes=np.array([regimes[index].value for index in chosen]),
        ramp_lag_months=float(sum(1.0 - share for share in niche_norms.series("ramp_up_share"))),
        discount_monthly=(1.0 + context.norms.discount_rate()) ** (1.0 / MONTHS_PER_YEAR) - 1.0,
    )
