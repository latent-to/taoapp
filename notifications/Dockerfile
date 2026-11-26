# Built from the REPO ROOT (see .github/workflows/build.yml): the image needs
# etl/python/db_types.py for event decoding, imported as etl.python.db_types.
FROM debian:12-slim AS build
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt,sharing=locked \
    apt-get update && \
    apt-get install --no-install-suggests --no-install-recommends -y \
      curl \
      python3-dev \
      pkg-config \
      libssl-dev \
      libffi-dev \
      ca-certificates && \
    update-ca-certificates
RUN curl -LsSf https://astral.sh/uv/install.sh | sh && \
    /root/.local/bin/uv venv /venv
ENV PATH="/root/.local/bin:${PATH}"
COPY notifications/requirements.txt /requirements.txt
RUN --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv pip install --link-mode=copy --python /venv/bin/python --upgrade pip setuptools wheel && \
    uv pip install --link-mode=copy --python /venv/bin/python \
        -r /requirements.txt

# Copy the virtualenv and app into a distroless Python container
FROM gcr.io/distroless/python3-debian12
COPY --from=build /venv /venv
COPY notifications /app/notifications
# Namespace package (no __init__.py), same as the repo root layout.
COPY etl/python/db_types.py /app/etl/python/db_types.py
WORKDIR /app
ENV PYTHONPATH=/app

ENTRYPOINT ["/venv/bin/python3"]
CMD ["-m", "notifications.worker"]
