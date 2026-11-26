# TAOApp MCP Server

A Model Context Protocol (MCP) server for integrating with TAOApp API, providing comprehensive analytics and portfolio management tools for the Bittensor network.

## 🏗️ Project Structure

```
mcp/
├── 📄 requirements.txt          # 🔧 Python dependencies
├── 📄 MCP_README.md            # 📚 Documentation (this file)
├── 📁 .venv/                   # 🐍 Virtual environment (isolated dependencies)
├── 📁 server/                  # 🌐 FastAPI Web Layer (Frontend Integration)
│   ├── server.py               # 🎯 MAIN ENTRY POINT - FastAPI server (port 8080)
│   └── natural_tao_assistant.py # 🧠 AI processor & MCP client manager
└── 📁 mcp_servers/             # 🔧 Core MCP Implementation
    ├── tao_app_mcp.py          # 🎯 MCP server core (18 TAO analytics tools)
    ├── config.py               # ⚙️ Environment variables & API configuration
    ├── api_client.py           # 🌐 HTTP clients for TAOApp & GitHub APIs
    └── tool_descriptions.py    # 📝 MCP tool schemas & descriptions
```

### 🔄 **Call Flow & Dependencies**

```
Frontend → server.py → natural_tao_assistant.py → tao_app_mcp.py → api_client.py → TAOApp API
   ↑           ↑              ↑                      ↑               ↑              ↑
HTTP      FastAPI        OpenAI/MCP            MCP Tools      HTTP Client    External API
```

## 📁 File Descriptions

### 🎯 **Entry Points**

#### `server/server.py` - **Main FastAPI Server**

- **Purpose**: Primary entry point for frontend integration (port 8080)
- **Provides**: HTTP endpoints (`/api/query`, `/api/query/stream`, `/api/tools`, `/health`)
- **Dependencies**: `natural_tao_assistant.py`, FastAPI, uvicorn
- **Usage**: `python server/server.py` - starts web server for frontend integration

#### `mcp_servers/tao_app_mcp.py` - **MCP Server Core**

- **Purpose**: Pure MCP server with 18 TAO analytics tools
- **Provides**: MCP tool decorators, stdio transport, tool execution
- **Dependencies**: `config.py`, `api_client.py`, `tool_descriptions.py`, FastMCP
- **Usage**: Can be used directly with Claude Desktop or via stdio subprocess

### 🧠 **AI & Processing Layer**

#### `server/natural_tao_assistant.py` - **Natural Language Processor**

- **Purpose**: Bridges natural language queries to MCP tool execution
- **Functions**:
  - Query classification (TAO_RELATED, HELP, UNRELATED)
  - Tool selection and planning
  - OpenAI/OpenRouter integration for response generation
  - MCP client session management
- **Dependencies**: `tao_app_mcp.py` (as subprocess), OpenAI, MCP client libraries
- **Key Features**: Spawns MCP server as subprocess, manages stdio communication

### 🔧 **Configuration & Data Layer**

#### `mcp_servers/config.py` - **Configuration Hub**

- **Purpose**: Centralized configuration and environment management
- **Provides**:
  - API endpoints mapping (18 TAOApp endpoints)
  - Environment variable loading (.env support)
  - Default parameters (intervals, pagination, timeouts)
  - Headers and authentication setup
- **Dependencies**: `pathlib`
- **Key Variables**: `TAO_APP_API`, `TAO_API_KEY`, `OPENROUTER_API_KEY`, optional `GROQ_API_KEY` (response fallback), `CLASSIFICATION_MODEL`, `PLANNING_MODEL`, `RESPONSE_MODEL`, `SUMMARY_MODEL`

#### `mcp_servers/api_client.py` - **HTTP Client Layer**

- **Purpose**: HTTP communication with external APIs
- **Classes**:
  - `TaoAppClient`: All TAOApp API interactions (18 methods)
  - `GitHubClient`: GitHub README fetching for subnet information
- **Features**: Error handling, response processing, request formatting
- **Dependencies**: `requests`, `base64`, `config.py`
- **Singleton Instances**: `tao_client`, `github_client`

#### `mcp_servers/tool_descriptions.py` - **Tool Schema Definitions**

- **Purpose**: MCP tool descriptions and parameter schemas
- **Contains**: `TOOL_DESCRIPTIONS` dictionary with 18 tool definitions
- **Structure**: Each tool has description, input schema, required parameters
- **Dependencies**: None (pure data file)
- **Usage**: Imported by `tao_app_mcp.py` for tool registration

### 📦 **Supporting Files**

#### `requirements.txt` - **Python Dependencies**

- **Purpose**: Defines all required Python packages
- **Key Dependencies**: `mcp>=1.0.0`, `fastapi>=0.104.0`, `openai>=1.0.0`, `requests>=2.31.0`
- **Usage**: `pip install -r requirements.txt`

#### `.venv/` - **Virtual Environment**

- **Purpose**: Isolated Python environment with dependencies
- **Created**: `python3 -m venv .venv`
- **Activated**: `source .venv/bin/activate`

### 🔗 **Import Dependencies Summary**

```python
# server.py imports:
from natural_tao_assistant import NaturalTAOAssistant

# natural_tao_assistant.py imports:
from mcp.client.session import ClientSession
from openai import OpenAI

# tao_app_mcp.py imports:
from config import MCP_SERVER_NAME, MCP_INSTRUCTIONS
from tool_descriptions import TOOL_DESCRIPTIONS
from api_client import tao_client, github_client

# api_client.py imports:
from config import TAO_APP_API, HEADERS, API_ENDPOINTS
```

**🎯 All files are interconnected and required for the system to function properly.**

## 🛠️ Setup

### Environment Variables

```bash
# Required API Keys
export TAO_APP_API="https://api.tao.app"
export TAO_API_KEY="your_api_key_here"
export OPENROUTER_API_KEY="your_api_key_here"

# Optional — Groq API key for final response fallback
export GROQ_API_KEY="your_groq_key_here"

# Optional model overrides (these are the defaults; omit to use them as-is)
export CLASSIFICATION_MODEL="openai/gpt-oss-20b:nitro"
export PLANNING_MODEL="openai/gpt-oss-20b:nitro"
export RESPONSE_MODEL="deepseek/deepseek-v4-flash"
export SUMMARY_MODEL="openai/gpt-oss-20b:nitro"
```

### Installation

```bash
pip install requests mcp
```

### Running the Server

```bash
# Run the MCP server (for Claude Desktop integration)
cd mcp_servers
python tao_app_mcp.py

# Or run the web server (for web applications)
cd server
python server.py
```

## 🧪 Testing with MCP Inspector

You can test your MCP server using the official MCP Inspector:

```bash
# Install MCP Inspector
npx @modelcontextprotocol/inspector
```

This will open a web interface where you can:

- Test all available tools
- Inspect request/response formats
- Debug connection issues
- Validate tool descriptions

## 🖥️ Claude Desktop Integration

### Step 1: Download Claude Desktop

Download and install Claude Desktop from [claude.ai](https://claude.ai/download)

### Step 2: Open Configuration

In Claude Desktop:

1. Go to **Claude > Settings > Developer**
2. Click **Edit Config** to open the configuration file

### Step 3: Edit Configuration

Edit the file to the following:

```json
{
  "mcpServers": {
    "tao-app": {
      "command": "python",
      "args": ["/path/to/your/tao_app_mcp/mcp_servers/tao_app_mcp.py"],
      "env": {
        "TAO_API_KEY": "...your_api_key_here",
        "OPENROUTER_API_KEY": "...your_api_key_here",
        "GROQ_API_KEY": "...optional_for_fallback...",
        "TAO_APP_API": "https://api.tao.app",
        "CLASSIFICATION_MODEL": "openai/gpt-oss-20b:nitro",
        "PLANNING_MODEL": "openai/gpt-oss-20b:nitro",
        "RESPONSE_MODEL": "deepseek/deepseek-v4-flash",
        "SUMMARY_MODEL": "openai/gpt-oss-20b:nitro"
      }
    }
  }
}
```

**Important**: Replace `/path/to/your/tao_app_mcp/mcp_servers/tao_app_mcp.py` with the actual absolute path to your `tao_app_mcp.py` file. You can also replace the `command` field with your path to venv

### Step 4: Restart Claude Desktop

Close and reopen Claude Desktop to load the new MCP server.

### Step 5: Verify Connection

In Claude Desktop, you should now be able to use commands like:

- "Get current TAO metrics"
- "Show me subnet 18 information"
- "Get portfolio for coldkey [address]"

## 🔧 Configuration Options

### AI Model Configuration

Savant uses four configurable models via OpenRouter (prefix `groq/` to route a model to Groq instead):

- **Classification Model** (`CLASSIFICATION_MODEL`): Determines if queries are TAO-related  
  - Default: `openai/gpt-oss-20b:nitro`
- **Planning Model** (`PLANNING_MODEL`): Tool selection and parameter planning  
  - Default: `openai/gpt-oss-20b:nitro`
- **Response Model** (`RESPONSE_MODEL`): Final natural-language answers  
  - Default: `deepseek/deepseek-v4-flash`
- **Summary Model** (`SUMMARY_MODEL`): Rolling session summaries every N turns  
  - Default: `openai/gpt-oss-20b:nitro`

Response generation falls back through a secondary OpenRouter model then Groq if the primary fails. Set `GROQ_API_KEY` to enable the Groq step.

### API Intervals

- `5min`, `15min`, `1hour`, `1day` for most analytics
- Custom intervals for OHLC data

### Pagination

- Default page size: 1000 (configurable up to 1000)
- Page-based navigation for large datasets

### Time Ranges

- ISO-8601 format timestamps
- Optional start/end parameters for historical data

## 🔌 Integration Options:

- **Direct MCP**: Use `tao_app_mcp.py` directly with Claude Desktop for structured tool access
- **Web Application**: Use `server.py` for HTTP-based applications with natural language queries
- **Programmatic**: Import `natural_tao_assistant.py` in your own Python applications

This architecture allows the same core functionality to be accessed through multiple interfaces depending on your needs.

## 📚 Useful Links

- **MCP Documentation**: [Model Context Protocol Docs](https://modelcontextprotocol.io/docs)
- **MCP Inspector**: [GitHub Repository](https://github.com/modelcontextprotocol/inspector)
  Official MCP protocol ( you can do a base server with it): https://github.com/modelcontextprotocol/python-sdk,
  How MCP works https://modelcontextprotocol.io/introduction,
  Prompting guides, that can be used in calling of the tools ( usually the descriptions of each tool go to system prompt): https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/overview

## 🤝 Contributing

When adding new tools:

1. Add the API endpoint to `config.py`
2. Add the client method to `api_client.py`
3. Add the description to `tool_descriptions.py`
4. Add the MCP tool decorator in `mcp_servers/tao_app_mcp.py`

This structure ensures consistency and maintainability across all tools.
