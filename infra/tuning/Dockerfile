# Offline extension for two existing CPU images built with Python 3.12.
# Build with the services/backend/app directory as the context.
ARG API_IMAGE=lamina-workbench-api:local
ARG CELL_IMAGE=lamina-workbench-hovernext:local
FROM ${CELL_IMAGE} AS cells
FROM ${API_IMAGE}
ENV PYTHONPATH=/app:/opt/hovernext HF_HUB_OFFLINE=1
COPY --from=cells /model-service/upstream_model.py /model-service/LICENSE /model-service/README.md /opt/hovernext/
COPY --from=cells /usr/local/lib/python3.12/site-packages/timm /opt/hovernext/timm
COPY --from=cells /usr/local/lib/python3.12/site-packages/efficientnet_pytorch /opt/hovernext/efficientnet_pytorch
COPY --from=cells /usr/local/lib/python3.12/site-packages/pretrainedmodels /opt/hovernext/pretrainedmodels
COPY --from=cells /usr/local/lib/python3.12/site-packages/segmentation_models_pytorch /opt/hovernext/segmentation_models_pytorch
COPY --from=cells /usr/local/lib/python3.12/site-packages/six.py /opt/hovernext/
COPY --from=cells /usr/local/lib/python3.12/site-packages/munch /opt/hovernext/munch
COPY . /app/app/
RUN python -c "from upstream_model import get_model; from app.services import preset_tuning"
