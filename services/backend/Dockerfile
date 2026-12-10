ARG BASE_IMAGE=python:3.12-slim
FROM ${BASE_IMAGE}

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_ENDPOINT=https://hf-mirror.com

WORKDIR /app

# OpenSlide 为可选依赖：用于读取 Aperio SVS 等厂商格式；安装失败时回退到 tifffile
RUN (apt-get update && apt-get install -y --no-install-recommends \
        libopenslide0 libgomp1 && rm -rf /var/lib/apt/lists/*) || \
    echo "跳过 OpenSlide 安装，将使用 tifffile 读取通用金字塔 TIFF"

COPY requirements.txt .
RUN pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
