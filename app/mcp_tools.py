"""Bridge between MCP servers and Gemini Live function calling.

The Strands agent used to own the MCP connections; with the direct google-genai
rewrite we manage them ourselves. Tools still execute on this server - the
whole point is that no credentials ever reach Google. Gemini only sees the
function declarations and the results.
"""

import json
import logging
import os
from contextlib import AsyncExitStack

import httpx2
from mcp import ClientSession

# mcp renamed the helper between releases: <=1.29 exports streamablehttp_client,
# newer versions export streamable_http_client. Support both so the local venv
# and the Docker image (which installs latest) both work.
try:
    from mcp.client.streamable_http import streamablehttp_client
except ImportError:
    from mcp.client.streamable_http import (
        streamable_http_client as streamablehttp_client,
    )

logger = logging.getLogger(__name__)

# Gemini's Schema is a subset of JSON Schema; these keys make the Live API
# reject the declaration outright, so they are stripped recursively.
_UNSUPPORTED_KEYS = {"$schema", "additionalProperties", "title", "$defs", "definitions"}


def _sanitize_schema(schema):
    """Strip JSON Schema keys the Gemini API does not accept."""
    if isinstance(schema, dict):
        return {
            k: _sanitize_schema(v)
            for k, v in schema.items()
            if k not in _UNSUPPORTED_KEYS
        }
    if isinstance(schema, list):
        return [_sanitize_schema(v) for v in schema]
    return schema


class MCPToolRouter:
    """Connects to the configured MCP servers and routes Gemini tool calls.

    Usage: `await router.connect(...)`, pass `router.gemini_tools()` into the
    Live config, `await router.call(name, args)` on each tool_call, and
    `await router.aclose()` when the session ends.
    """

    def __init__(self) -> None:
        self._stack = AsyncExitStack()
        # tool name -> ClientSession that owns it
        self._sessions: dict[str, ClientSession] = {}
        self._policies: dict[str, dict] = {}
        self._declarations: list[dict] = []

    async def connect(self, config_file: str) -> None:
        """Connect all servers from mcp_servers.json and collect their tools.

        A broken MCP server must not take the voice assistant down with it -
        KITT without tools is still useful, KITT that refuses to start is not.
        """
        try:
            with open(config_file) as f:
                servers = json.load(f).get("mcpServers", {})
        except Exception as e:
            logger.warning(f"MCP config could not be loaded ({e}); running without tools")
            return

        for name, spec in servers.items():
            try:
                await self._connect_one(name, spec)
            except Exception as e:
                logger.warning(f"MCP server '{name}' failed to connect ({e}); skipping")

        logger.info(
            f"MCP: {len(self._declarations)} tool(s) from {len(servers)} server(s)"
        )

    async def _connect_one(self, name: str, spec: dict) -> None:
        # ponytail: only streamable-http is implemented - it is the only
        # transport in mcp_servers.json. stdio can be added when needed.
        url = spec.get("url") or os.getenv(spec.get("url_env", ""))
        if not url:
            raise ValueError("MCP server URL is not configured")
        if spec.get("path"):
            url = f"{url.rstrip('/')}/{spec['path'].lstrip('/')}"

        token = os.getenv(spec.get("token_env", ""))
        client = None
        if token:
            client = httpx2.AsyncClient(headers={"Authorization": f"Bearer {token}"})
            await self._stack.enter_async_context(client)

        # mcp 2.x yields (read, write); mcp 1.x yielded (read, write, get_session_id).
        streams = await self._stack.enter_async_context(
            streamablehttp_client(url, http_client=client)
        )
        read, write = streams[0], streams[1]
        session = await self._stack.enter_async_context(ClientSession(read, write))
        await session.initialize()

        listed = await session.list_tools()
        allowed_tools = spec.get("allowed_tools")
        tool_policies = spec.get("tool_policies", {})
        for tool in listed.tools:
            if allowed_tools and tool.name not in allowed_tools:
                continue
            if tool.name in self._sessions:
                logger.warning(f"MCP tool name collision '{tool.name}'; keeping first")
                continue
            # mcp 2.x uses snake_case (input_schema); 1.x used inputSchema.
            schema = getattr(tool, "input_schema", None) or getattr(
                tool, "inputSchema", None
            )
            self._sessions[tool.name] = session
            policy = tool_policies.get(tool.name, {})
            self._policies[tool.name] = policy
            description = tool.description or ""
            if policy.get("allowed_names"):
                description += " Allowed names: " + ", ".join(policy["allowed_names"])
            self._declarations.append(
                {
                    "name": tool.name,
                    "description": description,
                    "parameters": _sanitize_schema(schema or {}),
                }
            )

    def gemini_tools(self) -> list[dict]:
        """Tool config in the shape the Live API expects, or [] if no tools."""
        if not self._declarations:
            return []
        return [{"function_declarations": self._declarations}]

    async def call(self, name: str, args: dict) -> dict:
        """Execute one tool call; errors become payloads the model can read."""
        session = self._sessions.get(name)
        if session is None:
            return {"error": f"Unknown tool: {name}"}
        policy = self._policies.get(name, {})
        allowed_names = policy.get("allowed_names")
        if allowed_names and args.get("name") not in allowed_names:
            return {"error": "This entity is not allowed"}
        try:
            result = await session.call_tool(name, args or {})
        except Exception as e:
            return {"error": str(e)}

        texts = [c.text for c in result.content if getattr(c, "text", None)]
        payload = "\n".join(texts) if texts else ""
        # mcp 2.x: is_error; 1.x: isError.
        is_error = getattr(result, "is_error", None)
        if is_error is None:
            is_error = getattr(result, "isError", False)
        if is_error:
            return {"error": payload or "tool returned an error"}
        return {"result": payload}

    async def aclose(self) -> None:
        try:
            await self._stack.aclose()
        except Exception as e:
            logger.debug(f"MCP cleanup: {e}")