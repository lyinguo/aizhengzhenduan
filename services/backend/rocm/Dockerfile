ARG CPU_IMAGE=lamina-workbench-api:training-queue-20261213
ARG ROCM_IMAGE=im.perfxcloud.cn/df100/pytorch:2.7.0-rocm6.3
FROM ${CPU_IMAGE} AS packages
FROM ${ROCM_IMAGE}
WORKDIR /app
# Keep temporary host buffers from accumulating across large slides on the same worker.
ENV MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072
ENV PYTHONPATH=/opt/workbench-deps:/app PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
RUN --mount=from=packages,source=/usr/local/lib/python3.12/site-packages,target=/cpu-deps,ro \
    mkdir /opt/workbench-deps && cd /cpu-deps && \
    tar --exclude='torch*' --exclude='triton*' --exclude='nvidia*' --exclude='sympy*' --exclude='pip*' -cf - . | tar -xf - -C /opt/workbench-deps
COPY --from=packages /opt/hovernext /opt/hovernext
COPY research/hovernext/engine.py research/hovernext/profiles.py research/hovernext/gpu_predict.py /opt/hovernext/
COPY services/backend/app /app/app
RUN python3 -c "import torch, torchvision, openslide, app.worker; assert torch.version.hip; print(torch.__version__)"
ENTRYPOINT ["python3", "-m", "app.worker"]
