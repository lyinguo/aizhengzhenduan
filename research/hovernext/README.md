# Private HoVer-NeXt research service

This separate program is licensed **GPL-3.0-only**; see `LICENSE`. It communicates
with the main application over HTTP. `upstream_model.py` is the unchanged model
definition from [digitalpathologybern/hover_next_inference](https://github.com/digitalpathologybern/hover_next_inference).
Authors: Elias Baumann and collaborators. Please cite Baumann et al.,
*HoVer-NeXt: A Fast Nuclei Segmentation and Classification Pipeline for Next
Generation Histopathology*, MIDL 2024, and the references in the upstream README.

The CPU engine and HTTP interface are additions for this project. They use the
published instance probabilities, learned class head, class-specific PanNuke
thresholds, and watershed. Cell types are **not** inferred from shape rules.
Inference uses 256-pixel windows with a 224-pixel retained center, no test-time
augmentation or ensemble. This is not a reproduction of the paper's full GPU
pipeline or its accuracy results.

Weights are separately distributed on [Zenodo 10635618](https://zenodo.org/records/10635618),
under **CC BY-NC-SA 4.0**. Only private noncommercial research is enabled here.
Weights, samples and patient data are not bundled. Checkpoint:
`pannuke_convnextv2_tiny_1/train/best_model`, SHA256
`0c75821cfc2a0a49f7f75ebb57a4e4842f9ddd67798841180a6e3d8091261ed0`.

The class order is verified from upstream `hover_next_train/src/constants.py`
and `convert_pannuke_to_conic.py`: background channel 0; neoplastic,
inflammatory, connective, dead, epithelial channels 1–5. Inflammatory is not
equivalent to lymphocyte. PanNuke target scale is 0.25 µm/pixel. Known input
calibration is resampled to that scale; uncalibrated images retain native pixels
and explicitly report that scale and density cannot be validated.

The additional `lizard-mitosis` profile loads the real official
`lizard_convnextv2_tiny/train/best_model` (SHA256
`606f3f99c29d247c3c23ede4ca6751d9d413bf790fbf61f7c92fb6ec8d56d9fa`).
It has eight learned class channels including background, with seven foreground
types in the exact author order: neutrophil, epithelial-cell, lymphocyte,
plasma-cell, eosinophil, connective-tissue-cell and mitosis. See upstream
`src/constants.py`; target scale is **0.5 µm/pixel**, not PanNuke's 0.25.
Thresholds use the six `liz_test_param_dict.json` lizard-metric entries plus the
mitosis entry from `mit_test_param_dict.json`, as in upstream
`get_pp_params(..., mit_eval=True)`. The last foreground/seed values are 0.6/0.1.
Class area thresholds are the published Lizard constants. CPU tiling still
retains 224 of each 256 pixels without TTA or an ensemble; clinical accuracy
and cross-organ generalization are not established by integration tests.

Select `HOVERNEXT_PROFILE=lizard-mitosis` and point
`HOVERNEXT_WEIGHTS_FILE` to that externally downloaded checkpoint before using
`compose.cells.yml`. PanNuke remains the default standalone profile for backward
compatibility; an unknown profile, wrong checkpoint hash or wrong head shape
fails explicitly. Lizard admits at most 32 million input pixels and 8 million
calibrated inference pixels; PanNuke retains its 4 million limit. Input images
without calibration cannot bypass the inference pixel bound. Requests are
serialized to bound CPU/RAM use. Historical five-type or SAM jobs retain their
original identity; changing the service never relabels saved results.

Build with `docker build -f research/hovernext/Dockerfile .`, mount the external
checkpoint read-only at `/models/best_model.pth`, set `HOVERNEXT_WEIGHTS_PATH`, and
connect only to the private Compose network. No public host port is required.
All additions and the full corresponding model source are present in this
directory; preserve the GPL and upstream notices when distributing this component.
