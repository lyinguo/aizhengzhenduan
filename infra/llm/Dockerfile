ARG BASE_IMAGE=python:3.12-slim
FROM ${BASE_IMAGE} AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates && rm -rf /var/lib/apt/lists/*
ARG LLAMA_CPP_REF=b12977
RUN git clone --depth 1 --branch ${LLAMA_CPP_REF} https://github.com/ggml-org/llama.cpp.git /src/llama
RUN cmake -S /src/llama -B /src/build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_AVX512=OFF -DLLAMA_CURL=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF && cmake --build /src/build --target llama-server -j 4

FROM ${BASE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libstdc++6 && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/build/bin/ /opt/llama/
COPY --from=build /src/llama/LICENSE /opt/llama/LICENSE
ENV LD_LIBRARY_PATH=/opt/llama
USER 65534:65534
EXPOSE 8000
ENTRYPOINT ["/opt/llama/llama-server"]
