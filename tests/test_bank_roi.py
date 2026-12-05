import importlib.util
import sys
from pathlib import Path

import pytest
from openpyxl import load_workbook

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_bank_roi.py"
SPEC = importlib.util.spec_from_file_location("build_bank_roi", SCRIPT)
roi = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = roi
SPEC.loader.exec_module(roi)


def test_model_matches_document_numbers():
    model = roi.build_model()
    assert model.launch == pytest.approx(10_283_750)
    assert model.annual == pytest.approx(10_233_600)
    base = roi.summarize(model, roi.BASE)
    assert base.npv == pytest.approx(-97_958, abs=1_000)
    assert base.threshold - 1 == pytest.approx(0.0030, abs=1e-4)
    assert base.payback == pytest.approx(2.62, abs=0.005)
    assert base.irr == pytest.approx(0.167, abs=5e-4)
    cautious, optimistic = roi.summarize(model, 0), roi.summarize(model, 2)
    assert cautious.irr is None and cautious.payback is None
    assert cautious.npv < base.npv < optimistic.npv


def test_sensitivity_thresholds_bring_npv_to_zero():
    model = roi.build_model()
    for factor in roi.sensitivity(model):
        assert factor.base == pytest.approx(roi.summarize(model, roi.BASE).npv)
    reach = roi.sensitivity(model)[0]
    assert reach.threshold == pytest.approx(roi.summarize(model, roi.BASE).threshold)


def test_workbook_has_formulas_not_numbers(tmp_path):
    path = tmp_path / "bank_roi.xlsx"
    roi.build_workbook(path)
    book = load_workbook(path)
    assert book.sheetnames == ["Ввод", "Затраты", "Эффект", "Итоги", "Альтернативы", "Чувствительность"]
    summary = book["Итоги"]
    for column in "BCD":
        for row in range(3, 17):
            assert str(summary[f"{column}{row}"].value).startswith("="), f"Итоги!{column}{row}"
    for row in range(2, 9):
        for column in "BCDE":
            assert str(book["Чувствительность"][f"{column}{row}"].value).startswith("=")


def test_document_scenarios_match_model():
    document = Path(__file__).resolve().parents[1] / "docs" / "product" / "bank_roi.md"
    text = document.read_text(encoding="utf-8")
    model = roi.build_model()
    for scenario, name in enumerate(roi.SCENARIOS):
        result = roi.summarize(model, scenario)
        row = next(line for line in text.splitlines() if line.startswith(f"| {name} |"))
        cells = [cell.strip() for cell in row.strip("|").split("|")]
        assert cells[1:5] == [roi.money(flow) for flow in result.flows], name
        assert cells[5] == roi.money(result.npv), name
        assert cells[6] == ("нет" if result.irr is None else roi.share(result.irr)), name
        assert cells[7] == roi.share(result.roi), name
