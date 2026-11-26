FROM python:3.11-slim

RUN groupadd --gid 1000 appgroup && \
    useradd --uid 1000 --gid 1000 --no-log-init --system --home /app appuser

WORKDIR /api

COPY requirements.txt .
RUN --mount=type=cache,target=/root/.cache/pip pip install -r requirements.txt

COPY . /api

RUN chown -R 1000:1000 /api

USER 1000:1000

EXPOSE 8080
ENV PYTHONPATH=/.

CMD ["uvicorn", "api.main:app", "--host", "0.0.0.0", "--port", "8080"]
