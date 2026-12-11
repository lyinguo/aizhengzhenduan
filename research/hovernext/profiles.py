# SPDX-License-Identifier: GPL-3.0-only
"""Published checkpoint contracts; no category inference or fabricated remapping."""
PANNUKE = {
    "name": "pannuke", "model_name": "HoVer-NeXt PanNuke tiny fold 1",
    "sha256": "0c75821cfc2a0a49f7f75ebb57a4e4842f9ddd67798841180a6e3d8091261ed0",
    "mpp": .25, "source_pixels": 4_000_000, "inference_pixels": 4_000_000,
    "types": [
        {"key": "neoplastic", "label": "肿瘤性细胞核", "color": "#D64550"},
        {"key": "inflammatory", "label": "炎性细胞核", "color": "#DCA231"},
        {"key": "connective", "label": "结缔组织细胞核", "color": "#3E8EDE"},
        {"key": "dead", "label": "死亡细胞核", "color": "#9C6BB0"},
        {"key": "epithelial", "label": "非肿瘤性上皮细胞核", "color": "#64A16D"},
    ],
    "foreground": [.6, .6, .4, .5, .5], "seed": [.6, .6, .5, .5, .5],
    "min_area": [10]*5, "max_area": [20000, 20000, 20000, 3000, 10000],
    "threshold_source": "pannuke_test_param_dict.json / lizard metric",
}
LIZARD = {
    "name": "lizard-mitosis", "model_name": "HoVer-NeXt Lizard-Mitosis tiny",
    "sha256": "606f3f99c29d247c3c23ede4ca6751d9d413bf790fbf61f7c92fb6ec8d56d9fa",
    "mpp": .5, "source_pixels": 32_000_000, "inference_pixels": 8_000_000,
    "types": [
        {"key": "neutrophil", "label": "中性粒细胞", "color": "#00FF00"},
        {"key": "epithelial-cell", "label": "上皮细胞", "color": "#FF0000"},
        {"key": "lymphocyte", "label": "淋巴细胞", "color": "#0000FF"},
        {"key": "plasma-cell", "label": "浆细胞", "color": "#008000"},
        {"key": "eosinophil", "label": "嗜酸性粒细胞", "color": "#00FFFF"},
        {"key": "connective-tissue-cell", "label": "结缔组织细胞", "color": "#FFB366"},
        {"key": "mitosis", "label": "有丝分裂", "color": "#FF00FF"},
    ],
    # First six from liz_test_param_dict; mitosis from mit_test_param_dict.
    "foreground": [.5, .6, .7, .6, .7, .5, .6], "seed": [.2, .6, .6, .2, .5, .4, .1],
    "min_area": [30, 30, 20, 20, 30, 30, 15], "max_area": [5000]*7,
    "threshold_source": "liz_test_param_dict.json + mit_test_param_dict.json / lizard metric",
}

def get_profile(name):
    profiles = {p["name"]: p for p in (PANNUKE, LIZARD)}
    if name not in profiles:
        raise ValueError("HOVERNEXT_UNKNOWN_PROFILE")
    return profiles[name]
