# Python 3.14.10 to match the Render runtime (PYTHON_VERSION=3.14.10).
# inserter_emissions_raw needs 3.13+, and 3.14.6-3.14.8 leak memory through
# asyncio's await graph (CPython gh-152569, gh-157213). There is no distroless
# image for 3.14, so both stages use the official slim image.
FROM python:3.14.10-slim-bookworm AS build
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,target=/var/cache/apt,sharing=locked \
    apt-get update && \
    apt-get install --no-install-suggests --no-install-recommends -y \
      curl \
      pkg-config \
      libssl-dev \
      libffi-dev \
      ca-certificates && \
    update-ca-certificates
RUN curl -LsSf https://astral.sh/uv/install.sh | sh && \
    /root/.local/bin/uv venv --python /usr/local/bin/python3 /venv
ENV PATH="/root/.local/bin:${PATH}"
COPY requirements.txt /requirements.txt
RUN --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv pip install --link-mode=copy --python /venv/bin/python --upgrade pip setuptools wheel && \
    uv pip install --link-mode=copy --python /venv/bin/python \
        -r /requirements.txt

# Same base, so the virtualenv's interpreter link resolves in the final image
FROM python:3.14.10-slim-bookworm
COPY --from=build /venv /venv
COPY . /app/etl/python
WORKDIR /app/etl/python
ENV PYTHONPATH=/app

ENTRYPOINT ["/venv/bin/python3"]
CMD ["utils/create_tables.py"]
