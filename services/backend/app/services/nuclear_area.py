"""Area composition from saved instance masks; never infer area from counts."""
from __future__ import annotations

import math


def _positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def nuclear_area_statistics(instances: list[dict], types: list[dict]) -> dict:
    rows = {str(row["key"]): {"key": str(row["key"]), "label": row.get("label", str(row["key"])),
            "color": row.get("color", "#64748b"), "area_px": 0.0, "area_um2": 0.0}
            for row in types}
    excluded = 0
    for item in instances:
        area = item.get("area_px")
        if not _positive(area):
            excluded += 1
            continue
        key = str(item.get("type", "unknown"))
        row = rows.setdefault(key, {"key": key, "label": key, "color": "#64748b", "area_px": 0.0, "area_um2": 0.0})
        row["area_px"] += area
        physical = item.get("area_um2")
        row["area_um2"] = row["area_um2"] + physical if row["area_um2"] is not None and _positive(physical) else None
    total = math.fsum(row["area_px"] for row in rows.values())
    physical_rows = [row["area_um2"] for row in rows.values()]
    physical_total = math.fsum(physical_rows) if all(value is not None for value in physical_rows) else None
    for row in rows.values():
        row["percent"] = round(row["area_px"] * 100 / total, 4) if total else 0
        row["area_px"] = round(row["area_px"], 4)
        if row["area_um2"] is not None:
            row["area_um2"] = round(row["area_um2"], 4)
    return {"nuclei_area_distribution": list(rows.values()), "total_nuclear_area_px": round(total, 4),
            "total_nuclear_area_um2": round(physical_total, 4) if physical_total is not None else None,
            "nuclear_area_sampling": {"basis": "sum_saved_instance_mask_areas", "denominator": "sum_valid_selected_instance_areas",
                "selection": "centroid_inside_scope; entire_instance_area", "available": bool(total) or not instances,
                "valid_instances": len(instances) - excluded, "excluded_instances": excluded,
                "note": "按质心选入实例，累计其完整保存掩码面积；分母为有效实例总面积，不是细胞数量、ROI组织面积或原站含边缘标签的像素面积。"}}
