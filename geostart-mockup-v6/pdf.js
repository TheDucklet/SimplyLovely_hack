const geostartPdf = (() => {
  const horizon = 36;
  const quarterMonths = 3;
  const closeNpvShare = 0.1;
  const factorCount = 3;
  const nearbyCount = 5;
  const sourceCount = 7;
  const ink = "#172d38";
  const muted = "#4d6370";
  const green = "#176959";
  const blue = "#385c89";
  const pale = "#eaf5f1";
  const gray = "#f2f5f7";
  const line = "#d5e0e5";
  const riskNames = { low: "Низкий", medium: "Средний", high: "Высокий" };
  const activeColors = [green, blue];
  const intFormat = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 0,
  });
  const oneFormat = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const monthFormat = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 1,
  });
  const ratioFormat = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const percentFormat = new Intl.NumberFormat("ru-RU", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const dates = new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const months = [
    "Январь",
    "Февраль",
    "Март",
    "Апрель",
    "Май",
    "Июнь",
    "Июль",
    "Август",
    "Сентябрь",
    "Октябрь",
    "Ноябрь",
    "Декабрь",
  ];

  const exact = (value) => Number.isFinite(value);
  const number = (format, value) =>
    exact(value) ? format.format(value).replace(/\s/gu, " ") : "Нет данных";
  const money = (value) =>
    exact(value) ? number(intFormat, value) + " ₽" : "Нет данных";
  const percent = (value) => number(percentFormat, value);
  const prosePercent = (text) =>
    text.replace(
      /(\d+(?:[,.]\d+)?)\s*%/gu,
      (_, value) => number(oneFormat, Number(value.replace(",", "."))) + "%",
    );
  const ratio = (value) => number(ratioFormat, value);
  const term = (value) =>
    exact(value) ? number(monthFormat, value) + " мес." : "Нет данных";
  const signedMoney = (value) => (value > 0 ? "+" : "") + money(value);
  const yearRows = (economics) =>
    (economics?.monthly ?? []).filter(
      ({ month }) => month >= 1 && month <= horizon,
    );
  const riskText = (risk) => riskNames[risk] ?? "Нет данных";

  function summary(record, economics = record.economics) {
    const detail = record.detail;
    const metrics = economics?.metrics;
    const payback = metrics?.payback_horizons?.find(
      ({ months: value }) => value === horizon,
    );
    const horizonShare =
      economics?.horizon_months === horizon &&
      exact(metrics?.probability_no_payback)
        ? 1 - metrics.probability_no_payback
        : null;
    const steady = economics?.steady_month;
    const snapshot = record.snapshot ?? {};
    return {
      revenue: economics?.demand?.revenue_steady_month ??
        detail?.revenue_month ?? { p50: record.revenue },
      profit:
        metrics?.profit_steady_month?.p50 ??
        snapshot.profit ??
        detail?.profit_month_p50 ??
        record.profit,
      costs: steady
        ? costValues(steady)
        : (snapshot.costs ?? detail?.costs_month),
      typical: steady ? { revenue: steady.revenue, profit: steady.profit } : null,
      investment: economics?.investment?.total?.p50,
      capital:
        economics?.investment?.capex ?? snapshot.capex ?? detail?.capex_rub_p50,
      npv: metrics?.npv?.p50,
      payback: economics
        ? metrics?.payback_months?.p50
        : Object.hasOwn(snapshot, "payback")
          ? snapshot.payback
          : detail?.payback_months_p50,
      paidTerm:
        payback?.payback_months_when_paid?.p50 ??
        metrics?.payback_months_when_paid?.p50,
      paidShare:
        payback?.share_paid ??
        horizonShare ??
        detail?.payback_horizons?.find(({ months: value }) => value === horizon)
          ?.share_paid,
      risk: metrics?.risk_level ?? detail?.risk_level,
      breakEven: metrics?.break_even_revenue_month?.p50,
      breakEvenUnits: metrics?.break_even_units_per_day?.p50,
      unit:
        metrics?.unit_name === "заказ" ||
        record.niche?.startsWith("pickup_point")
          ? "заказов"
          : "чеков",
      credit: economics?.credit,
      tax: economics?.tax?.name,
    };
  }

  function costValues(steady) {
    const costs = {
      rent: steady.rent,
      payroll: steady.wages,
      contributions: steady.payroll_contributions,
      cogs: steady.cogs,
      taxes: steady.tax,
      vat: steady.vat,
      owner: steady.owner_contributions,
      other: steady.other,
    };
    return {
      ...costs,
      total: Object.values(costs).reduce((sum, value) => sum + value, 0),
    };
  }

  function commonMetrics(record, model = summary(record)) {
    const values = model.credit;
    return [
      ["Выручка в месяц, p10", money(model.revenue.p10)],
      ["Выручка в месяц, p50", money(model.revenue.p50)],
      ["Выручка в месяц, p90", money(model.revenue.p90)],
      [
        "Расходы в месяц",
        money(model.typical ? model.revenue.p50 - model.profit : model.costs?.total),
      ],
      ["Прибыль в месяц, p50", money(model.profit)],
      ["Вложения", money(model.investment ?? model.capital)],
      ["NPV, p50", money(model.npv)],
      ["Окупаемость", paybackTime(record, model)],
      ["Доля окупившихся за 36 мес.", percent(model.paidShare)],
      ["Риск", riskText(model.risk)],
      ["Безубыточность в месяц", money(model.breakEven)],
      [
        "Безубыточность в день",
        exact(model.breakEvenUnits)
          ? number(oneFormat, model.breakEvenUnits) + " " + model.unit
          : "Нет данных",
      ],
      ["Налоговый режим", model.tax ? prosePercent(model.tax) : "Нет данных"],
      ["Сумма кредита", money(values?.amount)],
      [
        "Первый платёж",
        values && values.amount === 0
          ? "Кредит не используется"
          : money(values?.first_payment),
      ],
      ["DSCR первого года, p50", ratio(values?.dscr_first_year?.p50)],
    ];
  }

  function paybackTime(record, model) {
    if (exact(model.paidTerm))
      return term(model.paidTerm) + " среди окупившихся";
    if (exact(model.payback)) return term(model.payback);
    if (model.paidShare === 0) return "Нет окупаемости за 36 мес.";
    return record.economics ? "Нет срока в расчёте" : "Нет срока в снимке";
  }

  function paybackSentence(model) {
    if (!exact(model.paidShare))
      return exact(model.payback)
        ? "Срок по снимку – " + term(model.payback) + "."
        : "";
    const usual = exact(model.paidTerm)
      ? ", обычно за " + term(model.paidTerm)
      : "";
    return (
      "Окупается в " +
      percent(model.paidShare) +
      " сценариев" +
      usual +
      " при горизонте 36 мес."
    );
  }

  function verdict(model) {
    if (model.npv < 0 && model.paidShare < 0.5)
      return "По прогнозу вложения чаще всего не покрываются за 36 месяцев.";
    if (model.npv > 0 && model.risk === "low")
      return "Прогноз показывает положительный NPV и низкий риск убытка.";
    if (model.npv < 0)
      return "По медиане дисконтированных потоков проект убыточен.";
    if (model.risk === "high" || model.profit < 0)
      return "Прогноз показывает повышенный риск убытка.";
    if (model.npv > 0)
      return "Прогноз показывает положительный NPV при разных сроках окупаемости по сценариям.";
    if (exact(model.payback)) return "В снимке есть оценка срока окупаемости.";
    return "Для итогового решения нужен полный финансовый расчёт.";
  }

  function conclusion(first, second) {
    const a = summary(first);
    const b = summary(second);
    if (!exact(a.npv) || !exact(b.npv))
      return "Для вывода по NPV нужен полный расчёт по обоим адресам.";
    const label = (side) => "адрес " + (side + 1);
    const winner = a.npv >= b.npv ? 0 : 1;
    const capitalized = (side) => "Адрес " + (side + 1);
    if (a.npv < 0 && b.npv < 0)
      return a.npv === b.npv
        ? "По NPV ни один адрес не окупается за горизонт расчёта, потери равны."
        : "По NPV ни один адрес не окупается за горизонт расчёта, " +
            label(winner) +
            " теряет меньше.";
    const typical = [a.paidTerm ?? a.payback, b.paidTerm ?? b.payback];
    const feasible = [
      a.paidShare === 0 ? Infinity : typical[0],
      b.paidShare === 0 ? Infinity : typical[1],
    ];
    const comparable = feasible.every(
      (value) => exact(value) || value === Infinity,
    );
    const fastest =
      comparable && feasible[0] !== feasible[1]
        ? Number(feasible[1] < feasible[0])
        : null;
    const shareLeader =
      exact(a.paidShare) && exact(b.paidShare) && a.paidShare !== b.paidShare
        ? Number(b.paidShare > a.paidShare)
        : null;
    const gap = Math.abs(a.npv - b.npv);
    const sameSign = a.npv < 0 === b.npv < 0;
    if (
      gap === 0 ||
      (sameSign &&
        gap < Math.max(Math.abs(a.npv), Math.abs(b.npv)) * closeNpvShare)
    ) {
      if (fastest !== null) {
        const note =
          shareLeader !== null && shareLeader !== fastest
            ? ", хотя " +
              label(shareLeader) +
              " окупается в большей доле сценариев"
            : "";
        return (
          "Адреса сопоставимы по NPV, " +
          label(fastest) +
          " обычно окупается быстрее" +
          note +
          "."
        );
      }
      if (shareLeader !== null)
        return (
          "Адреса сопоставимы по NPV, у адреса " +
          (shareLeader + 1) +
          " выше доля окупившихся сценариев за 36 месяцев."
        );
      return "Адреса сопоставимы по NPV, выраженного преимущества по окупаемости нет.";
    }
    const note =
      fastest === null
        ? ""
        : fastest === winner
          ? " и обычно окупается быстрее"
          : ", хотя " + label(fastest) + " обычно окупается быстрее";
    return (
      capitalized(winner) + " выгоднее по NPV на " + money(gap) + note + "."
    );
  }

  const heading = (text) => ({ text, style: "heading" });
  const note = (text) => ({ text, style: "note" });
  const title = (text) => ({ text, style: "title" });
  const place = (record) => ({
    text: [record.name, record.cityName, record.nicheName]
      .filter(Boolean)
      .join(" · "),
    color: muted,
    margin: [0, 0, 0, 12],
  });
  const callout = (text) => ({
    table: { widths: ["*"], body: [[{ text, bold: true, fillColor: pale }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      paddingTop: () => 10,
      paddingBottom: () => 10,
      paddingLeft: () => 12,
      paddingRight: () => 12,
    },
    margin: [0, 0, 0, 10],
  });

  function table(headers, rows, widths, compact = false) {
    const style = compact ? "compact" : "table";
    const body = [
      headers.map((text) => ({
        text,
        bold: true,
        color: "#ffffff",
        fillColor: green,
        style,
      })),
      ...rows.map((row) =>
        row.map((text, index) => ({
          text,
          style,
          bold: index === 0,
          alignment: index ? "right" : "left",
        })),
      ),
    ];
    return {
      table: { headerRows: 1, widths, body, dontBreakRows: true },
      layout: {
        hLineColor: () => line,
        hLineWidth: () => 0.5,
        vLineWidth: () => 0,
        fillColor: (row) => (row % 2 === 0 ? gray : null),
        paddingLeft: () => 6,
        paddingRight: () => 6,
        paddingTop: () => (compact ? 3 : 4),
        paddingBottom: () => (compact ? 3 : 4),
      },
      margin: [0, 0, 0, compact ? 6 : 8],
    };
  }

  const labeled = (caption, rows) => [
    heading(caption),
    table(["Показатель", "Значение"], rows, ["*", "auto"]),
  ];

  function cover(record, model, label = "Черновик бизнес-плана") {
    const data = record.detail;
    const factors = [...(data?.factors ?? [])]
      .sort((a, b) => Math.abs(b.effect_rub) - Math.abs(a.effect_rub))
      .slice(0, factorCount)
      .map(({ name, effect_rub: effect }) => [name, signedMoney(effect)]);
    const signals = (data?.signals ?? [])
      .slice(0, factorCount)
      .map(([name, value, unit]) => [
        name,
        [number(monthFormat, value), unit].filter(Boolean).join(" "),
      ]);
    const span = ["p10", "p50", "p90"].map((key) => ({
      stack: [
        { text: key, style: "note", color: muted, margin: [0, 0, 0, 3] },
        {
          text: money(model.revenue[key]),
          bold: true,
          fontSize: 17,
          color: green,
        },
      ],
      margin: [0, 3, 0, 7],
    }));
    const metrics = [
      ["Прибыль в месяц, p50", money(model.profit)],
      ["Уровень риска", riskText(model.risk)],
    ];
    if (exact(model.npv)) metrics.push(["NPV, p50", money(model.npv)]);
    return [
      title(label),
      place(record),
      callout(verdict(model)),
      ...(record.scenarioLabel ? [note(record.scenarioLabel)] : []),
      heading("Выручка типового месяца"),
      { columns: span, columnGap: 10, margin: [0, 0, 0, 7] },
      ...labeled("Итог по проекту", metrics),
      ...(paybackSentence(model) ? [note(paybackSentence(model))] : []),
      ...(factors.length
        ? [
            heading("Главные факторы выручки"),
            table(["Фактор", "Влияние на выручку"], factors, ["*", "auto"]),
          ]
        : signals.length
          ? labeled("Показатели ячейки из снимка", signals)
          : []),
    ];
  }

  function operatingPage(economics, model) {
    const costNames = {
      rent: "Аренда",
      payroll: "Зарплаты",
      contributions: "Взносы работодателя",
      cogs: "Себестоимость",
      taxes: economics ? "Налог по режиму" : "Налоги",
      vat: "НДС",
      owner: "Взносы ИП",
      other: "Прочие расходы",
      total: "Всего",
    };
    const costs = Object.entries(costNames)
      .filter(([key]) => exact(model.costs?.[key]))
      .map(([key, name]) => [name, money(model.costs[key])]);
    const items = (economics?.investment?.items ?? []).map(
      ({ name, amount }) => [name, money(amount)],
    );
    const investment = items.length
      ? [...items, ["Вложения по медиане сценариев", money(model.investment)]]
      : exact(model.capital)
        ? [["Капитальные затраты", money(model.capital)]]
        : [];
    return [
      title("Расходы и вложения"),
      ...(costs.length ? labeled("Расходы типового месяца", costs) : []),
      ...(costs.length && model.typical
        ? [
            {
              text:
                `Статьи расходов относятся к типичному сценарию с выручкой ${money(model.typical.revenue)} ` +
                `и прибылью ${money(model.typical.profit)} в месяц. В сводке на первой странице – медианы по всем сценариям.`,
              fontSize: 9,
              color: "#475c53",
              margin: [0, 4, 0, 0],
            },
          ]
        : []),
      ...(economics?.tax
        ? [
            heading("Налоговый режим"),
            { text: prosePercent(economics.tax.name), bold: true },
            note(prosePercent(economics.tax.explanation)),
          ]
        : []),
      ...(investment.length ? labeled("Вложения на старте", investment) : []),
      ...(items.length
        ? [
            note(
              "Смета показывает статьи типичного сценария. Медиана считается по всем сценариям.",
            ),
          ]
        : []),
      ...(exact(model.breakEven) || exact(model.breakEvenUnits)
        ? labeled("Точка безубыточности", [
            ["Выручка в месяц", money(model.breakEven)],
            [
              "Число " + model.unit + " в день",
              number(oneFormat, model.breakEvenUnits),
            ],
          ])
        : []),
    ];
  }

  function quarters(rows) {
    return rows
      .filter(({ month }) => month % quarterMonths === 0)
      .map((current) => {
        const currentIndex = rows.indexOf(current);
        const previous = rows[currentIndex - quarterMonths];
        const first = rows[0];
        const opening =
          previous?.cumulative_project_cash ??
          first.cumulative_project_cash - (first.ebitda - first.taxes);
        return [
          String(current.month / quarterMonths),
          money(current.cumulative_project_cash - opening),
          money(current.cumulative_project_cash),
        ];
      });
  }

  function chart(series, labels) {
    const chartWidth = 495;
    const chartHeight = 134;
    const left = 64;
    const right = 479;
    const top = 12;
    const bottom = 111;
    const values = series
      .flat()
      .map(({ cumulative_project_cash: value }) => value)
      .filter(exact);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    const x = (month) => left + ((month - 1) / (horizon - 1)) * (right - left);
    const y = (value) =>
      bottom - ((value - min) / (max - min || 1)) * (bottom - top);
    const guides = [...new Set([min, (min + max) / 2, max])]
      .map(
        (value) =>
          '<line x1="' +
          left +
          '" x2="' +
          right +
          '" y1="' +
          y(value) +
          '" y2="' +
          y(value) +
          '" stroke="' +
          line +
          '"/>' +
          '<text x="' +
          (left - 7) +
          '" y="' +
          (y(value) + 3) +
          '" text-anchor="end">' +
          number(oneFormat, value / 1_000_000) +
          "</text>",
      )
      .join("");
    const ticks = [1, 6, 12, 18, 24, 30, 36]
      .map(
        (value) =>
          '<text x="' +
          x(value) +
          '" y="130" text-anchor="middle">' +
          value +
          "</text>",
      )
      .join("");
    const curves = series
      .map(
        (rows, index) =>
          '<polyline fill="none" stroke="' +
          activeColors[index] +
          '" stroke-width="2.2" stroke-linejoin="round" points="' +
          rows
            .filter(({ cumulative_project_cash: value }) => exact(value))
            .map(
              ({ month, cumulative_project_cash: value }) =>
                x(month) + "," + y(value),
            )
            .join(" ") +
          '"/>',
      )
      .join("");
    return [
      note("Накопленный поток проекта в млн ₽. По горизонтали месяцы работы."),
      {
        svg:
          '<svg xmlns="http://www.w3.org/2000/svg" width="' +
          chartWidth +
          '" height="' +
          chartHeight +
          '" viewBox="0 0 ' +
          chartWidth +
          " " +
          chartHeight +
          '">' +
          '<g fill="' +
          muted +
          '" font-size="9">' +
          guides +
          ticks +
          "</g>" +
          curves +
          "</svg>",
        margin: [0, 0, 0, 3],
      },
      ...(labels.length > 1
        ? [
            {
              columns: labels.map((text, index) => ({
                text,
                color: activeColors[index],
                bold: true,
              })),
              margin: [0, 0, 0, 6],
            },
          ]
        : []),
    ];
  }

  function creditRows(credit) {
    if (credit.amount <= 0)
      return [
        ["Кредит и платёж", "Кредит в расчёте не используется"],
        ["DSCR", "Не рассчитывается без кредита"],
        ["Предельный кредит, p50", money(credit.max_loan_rub?.p50)],
      ];
    return [
      [
        "Продукт и сумма",
        [credit.product_name, money(credit.amount)].filter(Boolean).join(" · "),
      ],
      [
        "Ставка и срок",
        percent(credit.rate_annual) + " годовых, " + term(credit.term_months),
      ],
      ["Первый платёж", money(credit.first_payment)],
      [
        "DSCR первого года / минимум, p50",
        ratio(credit.dscr_first_year?.p50) +
          " / " +
          ratio(credit.dscr_min?.p50),
      ],
      ["Проценты за срок кредита", money(credit.total_interest)],
      ["Предельный кредит, p50", money(credit.max_loan_rub?.p50)],
    ];
  }

  function cashPage(rows, credit) {
    const firstYear = rows
      .slice(0, 12)
      .map((row) => [
        months[row.calendar_month - 1] ?? String(row.month),
        money(row.revenue),
        money(row.net_profit),
      ]);
    return [
      title("Денежный поток на 36 месяцев"),
      ...chart([rows], []),
      {
        columns: [
          {
            width: "*",
            stack: [
              heading("Денежный поток по кварталам"),
              table(
                ["Кв.", "За квартал", "Накоплено"],
                quarters(rows),
                [25, "*", "*"],
                true,
              ),
            ],
          },
          {
            width: "*",
            stack: [
              heading("Первый год с сезонностью"),
              table(
                ["Месяц", "Выручка", "Прибыль"],
                firstYear,
                [52, "*", "*"],
                true,
              ),
            ],
          },
        ],
        columnGap: 12,
      },
      note(
        "Таблицы и график показывают сценарий с медианным NPV. Накопленный поток учитывает стартовые вложения.",
      ),
      ...(credit
        ? labeled("Кредит и покрытие платежей", creditRows(credit))
        : []),
    ];
  }

  function factorsPage(record, economics) {
    const data = record.detail;
    const sensitivities = (record.sensitivity?.factors ?? []).map(
      ({ name, low, high }) => [
        name,
        money(low.profit_steady_month_p50),
        money(high.profit_steady_month_p50),
      ],
    );
    const competitors = [...(data?.competitors ?? [])]
      .sort((a, b) => a.distance_m - b.distance_m)
      .slice(0, nearbyCount)
      .map(({ name, distance_m: distance }) => [
        name || "Без названия",
        number(intFormat, distance) + " м",
      ]);
    const assumptions = [
      ...(economics?.assumptions ?? []),
      ...(data?.assumptions ?? []),
    ];
    const district = assumptions.find(({ name }) =>
      name.startsWith("Ставка аренды района"),
    );
    const rental = district
      ? [
          heading("Аренда района"),
          {
            text:
              district.name +
              " – " +
              number(intFormat, district.value) +
              " " +
              district.unit,
          },
        ]
      : [];
    if (record.terms)
      rental.push(
        note(
          "В расчёте задана ставка " +
            money(record.terms.rate) +
            "/м² в месяц.",
        ),
      );
    const sources = new Map();
    for (const { name, source } of [district, ...assumptions].filter(Boolean)) {
      if (/^https?:\/\//u.test(source) && !sources.has(source))
        sources.set(source, name);
    }
    const allWarnings = [...new Set(economics?.warnings ?? [])];
    const warnings = allWarnings.slice(0, factorCount);
    return [
      title(economics ? "Чувствительность и место" : "Место и источники"),
      ...(sensitivities.length
        ? [
            heading("Чувствительность прибыли при изменении фактора на ±20,0%"),
            table(
              ["Отдельный фактор", "−20,0%", "+20,0%"],
              sensitivities,
              ["*", "auto", "auto"],
              true,
            ),
          ]
        : economics
          ? [note("Анализ чувствительности недоступен.")]
          : []),
      ...(competitors.length
        ? [
            heading("Ближайшие конкуренты"),
            table(["Название", "Расстояние"], competitors, ["*", "auto"], true),
          ]
        : exact(data?.nearby)
          ? [
              heading("Конкуренты рядом"),
              note(
                "В ячейке учтено " +
                  number(intFormat, data.nearby) +
                  " конкурентов в радиусе 500 м.",
              ),
            ]
          : []),
      ...rental,
      heading("Ограничения и источники"),
      note(
        "Оценки основаны на модели и допущениях. Выручка и прибыль зависят от фактических затрат и спроса.",
      ),
      ...warnings.map((warning) => note(prosePercent(warning))),
      ...(allWarnings.length > warnings.length
        ? [note("Остальные ограничения приведены в ответе финансовой модели.")]
        : []),
      ...[...sources].slice(0, sourceCount).map(([url, name]) => ({
        text: name + " · " + new URL(url).hostname,
        link: url,
        color: green,
        fontSize: 9,
        margin: [0, 0, 0, 2],
      })),
      ...(!sources.size && !record.point
        ? [
            {
              text: "Снимок ГеоСтарт и данные OpenStreetMap",
              link: "https://www.openstreetmap.org/copyright",
              color: green,
              fontSize: 8.5,
            },
          ]
        : []),
    ];
  }

  function mode(record) {
    if (!record.point)
      return "Снимок данных от " + (record.snapshotDate || "даты в интерфейсе");
    return record.scenarioLabel
      ? "Живой расчёт, сценарий «что если»"
      : "Живой расчёт";
  }

  function documentDefinition(pages, modeLabel) {
    const generated = dates.format(new Date());
    return {
      pageSize: "A4",
      pageMargins: [49, 53, 49, 49],
      defaultStyle: { font: "Roboto", fontSize: 10, color: ink },
      styles: {
        title: { fontSize: 24, bold: true, color: ink, margin: [0, 0, 0, 12] },
        heading: {
          fontSize: 12,
          bold: true,
          color: green,
          margin: [0, 6, 0, 5],
        },
        note: { fontSize: 9, color: muted, margin: [0, 2, 0, 5] },
        table: { fontSize: 10 },
        compact: { fontSize: 9 },
      },
      header: {
        text: "ГЕОСТАРТ",
        color: green,
        fontSize: 10,
        bold: true,
        margin: [49, 23, 49, 0],
      },
      footer: (current, total) => ({
        columns: [
          { text: modeLabel, width: "*" },
          { text: generated + " · " + current + "/" + total, width: "auto" },
        ],
        fontSize: 8.5,
        color: muted,
        margin: [49, 12, 49, 0],
      }),
      content: pages.map((stack, index) => ({
        stack,
        ...(index ? { pageBreak: "before" } : {}),
      })),
    };
  }

  function businessPlan(record, economics = record.economics) {
    const model = summary(record, economics);
    const rows = yearRows(economics);
    const pages = [cover(record, model), operatingPage(economics, model)];
    if (!economics)
      pages[0].push(
        note(
          "Доступные показатели показаны без разделов, для которых нет данных.",
        ),
      );
    if (rows.length === horizon) pages.push(cashPage(rows, model.credit));
    else if (economics)
      pages[0].push(note("В расчёте нет помесячных потоков на весь горизонт."));
    pages.push(factorsPage(record, economics));
    return documentDefinition(pages, mode(record));
  }

  function comparison(first, second) {
    const a = summary(first);
    const b = summary(second);
    const rightMetrics = new Map(commonMetrics(second, b));
    const rows = commonMetrics(first, a)
      .map(([label, value]) => [label, value, rightMetrics.get(label)])
      .filter(
        ([, firstValue, secondValue]) =>
          firstValue !== "Нет данных" || secondValue !== "Нет данных",
      );
    const left = yearRows(first.economics);
    const right = yearRows(second.economics);
    const modeLabel =
      mode(first) === mode(second)
        ? mode(first)
        : mode(first) + " / " + mode(second);
    const coverPage = [
      title("Сравнение адресов"),
      callout(conclusion(first, second)),
      table(
        ["Показатель", first.name || "Адрес 1", second.name || "Адрес 2"],
        rows,
        ["32%", "*", "*"],
        true,
      ),
      ...(left.length === horizon && right.length === horizon
        ? chart([left, right], ["Адрес 1", "Адрес 2"])
        : [
            note(
              "Для общего графика нужны помесячные потоки по обоим адресам.",
            ),
          ]),
    ];
    return documentDefinition(
      [
        coverPage,
        cover(first, a, "Итог по адресу 1"),
        cover(second, b, "Итог по адресу 2"),
      ],
      modeLabel,
    );
  }

  return { businessPlan, comparison, summary, commonMetrics, money };
})();
