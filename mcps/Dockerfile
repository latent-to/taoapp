FROM debian:12-slim AS build
RUN --mount=type=cache,target=/var/cache/apt \
    apt-get update && \
    apt-get install --no-install-suggests --no-install-recommends --yes \
    curl \
    python3-dev \
    pkg-config \
    libssl-dev \
    libffi-dev \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/* \ && \
    rm -f /etc/ssl/certs/ca-bundle.crt \ && \
    apt-get reinstall ca-certificates && \
    update-ca-certificates && \
    curl -LsSf https://astral.sh/uv/install.sh | sh && \
    /root/.local/bin/uv venv /venv
COPY requirements.txt /requirements.txt
RUN /root/.local/bin/uv pip install setuptools wheel -r /requirements.txt --directory /venv

# Copy the virtualenv and app into a distroless Python container
FROM gcr.io/distroless/python3-debian12
COPY --from=build /venv /venv
COPY . /app
WORKDIR /app

ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

ENTRYPOINT ["/venv/bin/python3"]
CMD ["server/server.py"]
