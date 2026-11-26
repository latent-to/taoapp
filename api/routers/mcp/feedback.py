import json
from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import MCPFeedbackRequest

router = APIRouter()


@router.put("/mcp/feedback", response_model=dict, include_in_schema=False)
async def submit_mcp_feedback(
    data: MCPFeedbackRequest,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Submit feedback for an MCP assistant response to ClickHouse.
    This endpoint is not included in the API documentation.
    """
    try:
        # Prepare the data for insertion
        # ClickHouse expects Array(String) format for toolsUsed and Array(JSON) for paramsUsed
        tools_used_array = data.toolsUsed if data.toolsUsed else []
        params_used_array = data.paramsUsed if data.paramsUsed else []
        # Serialize sessionMemory as JSON string
        session_memory_json = (
            json.dumps(data.sessionMemory) if data.sessionMemory else "{}"
        )

        # Insert query for the feedback table
        query = """
            INSERT INTO feedback.mcp_assistant_feedback_log (
                timestamp,
                walletAddress,
                userQuery,
                response,
                toolsUsed,
                paramsUsed,
                modelUsed,
                feedback,
                sessionMemory
            ) VALUES (
                %(timestamp)s,
                %(walletAddress)s,
                %(userQuery)s,
                %(response)s,
                %(toolsUsed)s,
                %(paramsUsed)s,
                %(modelUsed)s,
                %(feedback)s,
                %(sessionMemory)s
            )
        """

        params = {
            "timestamp": data.timestamp,
            "walletAddress": data.walletAddress,
            "userQuery": data.userQuery,
            "response": data.response,
            "toolsUsed": tools_used_array,  # Pass as array, not string
            "paramsUsed": params_used_array,  # Pass as array of objects
            "modelUsed": data.modelUsed,
            "feedback": data.feedback,
            "sessionMemory": session_memory_json,
        }

        # Execute the insert query
        await client.query(query, parameters=params)

        return {"success": True, "message": "Feedback submitted successfully"}

    except Exception as error:
        logger.exception("Error submitting MCP feedback", exc_info=error)
        raise HTTPException(
            status_code=500, detail=f"Failed to submit feedback: {str(error)}"
        )
