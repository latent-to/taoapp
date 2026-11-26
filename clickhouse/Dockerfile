FROM python:3.13-slim

RUN pip install --no-cache-dir clickhouse-connect[async]

COPY . /app/clickhouse
WORKDIR /app
ENV PYTHONPATH=/app

CMD ["sh", "-c", "python -m clickhouse.tools.load && python -m clickhouse.tools.migrate"]
