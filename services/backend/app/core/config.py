"""运行配置：全部通过环境变量注入，容器与本地开发共用。"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "癌症AI平台"
    app_version: str = "1.0.0"
    api_prefix: str = "/api/v1"
    app_secret: str = "change-me-in-production"
    access_token_expire_minutes: int = 60 * 24

    database_url: str = "mysql+pymysql://lamina:lamina@127.0.0.1:3306/lamina?charset=utf8mb4"

    data_root: Path = Path("/data")
    # 数据子目录
    slides_dir: str = "slides"
    uploads_dir: str = "uploads"
    results_dir: str = "results"
    tile_cache_dir: str = "tile-cache"
    datasets_dir: str = "datasets"
    models_dir: str = "models"
    exports_dir: str = "exports"

    # 上传限制
    max_upload_bytes: int = 5 * 1024**3
    upload_chunk_bytes: int = 16 * 1024**2
    upload_session_hours: int = 24

    # 切片限制
    max_slide_edge: int = 150_000
    max_slide_pixels: int = 12_000_000_000
    raster_import_max_pixels: int = 32_000_000
    dzi_tile_size: int = 254
    dzi_overlap: int = 1
    jpeg_quality: int = 85

    # 分析
    analysis_default_device: str = "cuda"
    analysis_batch_size: int = 8
    job_lease_seconds: int = 45
    job_timeout_seconds: int = 900
    max_analysis_cells: int = 50_000_000

    # 模型
    hf_endpoint: str = "https://hf-mirror.com"
    sam_weights_url: str = "https://dl.fbaipublicfiles.com/segment_anything/sam_vit_b_01ec64.pth"
    phikon_repo: str = "owkin/phikon-v2"
    enable_heavy_models: bool = True

    # Optional OpenAI-compatible service. Empty URL keeps reports explicitly rule-based.
    report_llm_base_url: str = ""
    report_llm_api_key: str = ""
    report_llm_model: str = ""
    report_llm_local: bool = False
    report_llm_weights_sha256: str = ""
    report_llm_timeout_seconds: int = 240
    report_llm_max_tokens: int = 1800
    translation_cache_hours: int = 24
    report_llm_stream: bool = False
    report_llm_deadline_seconds: int = 1800
    report_llm_min_available_mib: int = 3584
    report_max_per_hour: int = 10

    # Explicitly opt in only for the noncommercial research scope of these weights.
    research_models_enabled: bool = False
    her2_weights_path: str = ""
    virtual_stain_max_pixels: int = 16_000_000
    lung_weights_path: str = ""
    lung_weights_sha256: str = ""
    lung_max_pixels: int = 16_000_000
    shg_weights_path: str = ""
    shg_max_pixels: int = 4_000_000
    gpu_assist_min_host_bytes: int = 4 * 1024**3
    # Enable only where an idle peer beats the single-GPU pipeline.
    wsi_shg_gpu_assist: bool = True
    wsi_her2_gpu_assist: bool = False
    wsi_streaming_enabled: bool = False
    wsi_streaming_max_pixels: int = 10_000_000_000
    wsi_streaming_disk_reserve_bytes: int = 10 * 1024**3
    fine_tissue_weights_path: str = ""
    fine_tissue_max_pixels: int = 16_000_000
    fine_tissue_max_grid_cells: int = 2_000_000
    gdc_native_sources_dir: str = ""
    hovernext_base_url: str = ""
    hovernext_max_pixels: int = 32_000_000
    hovernext_profile: Literal["pannuke", "lizard-mitosis"] = "pannuke"
    translation_enabled: bool = False
    translation_models_path: str = ""
    translation_max_per_hour: int = 1000

    # 演示与样例数据
    seed_on_startup: bool = True
    precompute_demo_results: bool = True
    default_admin_username: str = "admin"
    default_admin_password: str = "Lamina@2026"

    cors_origins: str = "*"

    @property
    def slides_path(self) -> Path:
        return self.data_root / self.slides_dir

    @property
    def uploads_path(self) -> Path:
        return self.data_root / self.uploads_dir

    @property
    def results_path(self) -> Path:
        return self.data_root / self.results_dir

    @property
    def tile_cache_path(self) -> Path:
        return self.data_root / self.tile_cache_dir

    @property
    def datasets_path(self) -> Path:
        return self.data_root / self.datasets_dir

    @property
    def models_path(self) -> Path:
        return self.data_root / self.models_dir

    @property
    def exports_path(self) -> Path:
        return self.data_root / self.exports_dir

    def ensure_dirs(self) -> None:
        for p in (
            self.slides_path,
            self.uploads_path,
            self.results_path,
            self.tile_cache_path,
            self.datasets_path,
            self.models_path,
            self.exports_path,
        ):
            p.mkdir(parents=True, exist_ok=True)


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    settings.ensure_dirs()
    return settings
