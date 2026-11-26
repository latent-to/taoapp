# TAOApp

TAOApp is a Bittensor dashboard with a Next.js frontend, FastAPI backend,
ClickHouse data pipelines, and supporting services.

## License

TAOApp's original source code is available under the [MIT License](LICENSE).
Third-party components remain subject to their own licenses; see
[Third-party notices](THIRD_PARTY_NOTICES.md).

TradingView Advanced Charts is excluded from this repository because it is
separately licensed. The app builds without it and displays an unavailable-chart
message where an advanced chart would appear. If you have the required license,
install the official `charting_library` assets privately in
`frontend/public/static/charting_library/` and set
`NEXT_PUBLIC_ENABLE_ADVANCED_CHARTS=true` in the frontend environment. See the
[frontend setup guide](frontend/README.md#optional-advanced-charts) for details.

---

## <center>Architecture</center>

```mermaid
flowchart TD
    subgraph Ingesters["Ingesters"]
        I1["inserter_all_subnets"]
        I2["events_to_staking_events_mv"]
        I3["price_sustainability_updater"]
        I4["inserter_metagraphs"]
    end
    subgraph Transformer["Transformer"]
        T1["transformer_all_subnets"]
    end
    subgraph subGraph2["Default Tables"]
        DT1["dynamic_info_all_subnets"]
        DT2["block_info"]
        DT3["staking_events_all_subnets"]
        DT4["stake_allocation"]
        DT5["stake_info"]
    end
    subgraph subGraph3["Serving Tables"]
        st1["analytics"]
        st2["analytics_macro"]
        st3["filled_stake_info"]
        st4["analytics_subnets"]
        st5["subnet_screener"]
        st6["portfolio_allocation"]
        st7["price_sustainability_360_blocks"]
        st8["tao_coin_metrics"]
        st9["analytics_subnet_valuation"]
        st10["serving.portfolio_pnl"]
        st11["subnet_holders"]
        st12["portfolio_balance_breakdown"]

        mv1["analytics_macro_5min"]
        mv2["analytics_subnets_15min"]
        mv3["estimated_root_apy_1h"]
        mv4["analytics_metagraphs"]
    end
    subgraph subGraph5["Raw Tables"]
        rt1["metagraphs"]
    end

    I1 -- Inserts data --> DT1 & st8
    I2 -- Inserts data --> DT3
    I3 -- Updates data --> st7
    st2 -- Source for --> T1
    DT1 -- Source for --> T1
    DT2 <-- Source & Insert --> T1
    DT3 -- Source for --> T1
    T1 -- Inserts data --> st2
    st2 -- 10m Refreshable MV --> mv1
    DT3 -- Incremental MV --> mv2
    st2 -- 45m Refreshable MV --> mv3
    I4 -- Inserts data --> rt1
    rt1 -- Incremental MV --> mv4
    DT1 -- 70m Refreshable MV --> st9
    DT3 -- 1m Refreshable MV --> st10
    DT4 -- 1m Refreshable MV --> st10
    DT3 -- 2m Refreshable MV --> st5
    DT4 -- 2m Refreshable MV --> st6
    DT5 -- 1H Refreshable MV --> st3
    DT4 -- 5m Refreshable MV --> st11
    st3 -- 15m Refreshable MV --> st12
    style Ingesters fill:#8c8c8c,color:#000000
    style Transformer fill:#8c8c8c,color:#000000
    style subGraph2 fill:#e8e5c5,color:#000000
    style subGraph3 fill:#e8e5c5,color:#000000
    style subGraph5 fill:#e8e5c5,color:#000000
```
---

## <center>Local Development</center>

GitHub Actions workflows are omitted from this source snapshot. Run the
checks documented in each component locally or configure your own automation.

This project consists of four main components:
1. Data pipeline with ClickHouse Database
2. Backend API (FastAPI)
3. Frontend (Next.js)
4. MCP Assistant (AI assistant service)

Enable pre-commit hook:
```bash
pip install pre-commit
pre-commit install
```

#### Example of `.env.testnet`
```dotenv
# Clickhouse server
CLICKHOUSE_HOST="localhost"
CLICKHOUSE_PORT=8123
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD="chlocalpass"
CLICKHOUSE_SECURE=0

# Clickhouse UI
VITE_CLICKHOUSE_URL="http://localhost:8123"

# API chain RPC (lite for live/relay; archive for historical accounting)
LITE_RPC_ENDPOINT=wss://test.finney.opentensor.ai:443
ARCHIVE_RPC_ENDPOINT=wss://test.finney.opentensor.ai:443

# ETL
RPC_ENDPOINT=wss://test.finney.opentensor.ai:443
```

NOTE (for `.env.local` based on Localnet Docker image): 
```dotenv
# Same local node for API lite/archive and ETL.
# ARCHIVE_ENDPOINT is the ETL archive/gapfill var (local docker is an archive node).
# ARCHIVE_RPC_ENDPOINT is the API historical-accounting var.
LITE_RPC_ENDPOINT=ws://127.0.0.1:9944
ARCHIVE_RPC_ENDPOINT=ws://127.0.0.1:9944
RPC_ENDPOINT=ws://127.0.0.1:9944
ARCHIVE_ENDPOINT=ws://127.0.0.1:9944
```

### <center>Clickhouse Setup</center>

At the root of the repository:

1. #### Start (use your env file instead of `.env.testnet`)
   ```bash
   docker-compose --env-file .env.testnet up -d
   ```

2. #### Access the services:
   - ClickHouse: pkill -f start.shlocalhost:8123
   - ClickHouse UI: [localhost:5521](http://localhost:5521)

3. #### Stop
   ```bash
   docker-compose down
   ```
   
4. #### In case you want to cleanup local CH server DB use next command:
   ```bash
   docker volume ls -q | grep clickhouse | xargs -r docker volume rm
   ```
---
### <center>API Setup</center>

The API is built with FastAPI and serves data from ClickHouse.

1. #### Create and activate a virtual environment:
   ```bash
   python3 -m venv venv_api
   source venv_api/bin/activate  # On Windows: venv_api\Scripts\activate
   ```

2. #### Install dependencies:
   ```bash
   pip install -r api/requirements.txt
   ```

3. #### Run the API server:
   ```bash
   uvicorn api.main:app --reload --host 0.0.0.0 --port 8000
   ```

4. #### Links:
- The API will be available at http://localhost:8000
- The API docs will be available at http://localhost:8000/docs
---
### <center>Savant Setup</center>

Savant is an AI MCP assistant for Bittensor. It offers specialized tools for querying subnet data, analytics, portfolio information, reading official Bittensor docs, and more.

1. #### Navigate to the MCP directory and set up:
   ```bash
   cd mcps
   python -m venv venv
   source venv/bin/activate  # On Windows: venv\Scripts\activate
   pip install -r requirements.txt
   python mcp_servers/docs_sync.py
   ```

2. #### Run the server:
   ```bash
   python server/server.py
   ```
   The API will be available at http://localhost:8080

3. #### Alternatively, use Docker:
   ```bash
   docker-compose up -d
   ```

### <center>Frontend Setup</center>

The frontend is built with Next.js.

1. #### Navigate to the frontend directory:
   ```bash
   cd frontend
   ```

2. #### Install dependencies:
   ```bash
   yarn install
   ```

3. #### Run the development server:
   ```bash
   yarn dev
   ```

4. #### Links:
- The frontend will be available at http://localhost:3000
