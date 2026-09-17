"""KITT voice session: browser WebSocket <-> Gemini Live (direct google-genai).

Audio does not go straight from the car to Google, because the MCP tools have
to run here - that is the whole point. The browser sends 16 kHz PCM, we forward
it to Gemini Live, and stream 24 kHz PCM back.

This is a rewrite from Strands experimental bidi to the plain google-genai SDK.
Strands hid the Live API's explicit signals (interrupted, turn_complete,
tool_call) behind derived events, and every turn-boundary bug traced back to
that guessing. The direct SDK gives the signals verbatim:

    response.tool_call                  -> run MCP tool, send result back
    response.server_content.interrupted -> barge-in, drop buffered audio
    response.server_content.turn_complete -> end of turn
    response.data                       -> a chunk of synthesized audio

The browser protocol is unchanged (speaking / listening / interrupted /
transcript / tool / error + binary PCM frames), so the client needs no edits.

Audio is coalesced into ~0.5 s blocks before shipping: whole-turn aggregation
(the previous fix) was audibly laggy - the reply only started playing once the
whole turn had generated. Half-second blocks start playback almost instantly,
while still giving the browser far fewer, larger buffers to schedule than the
raw Gemini chunks (the tiny-chunk fire-hose is what made overlap bugs easy to
hit). The v3 player's monotonic playhead lines the blocks up sample-accurately.
"""

import asyncio
import json
import logging

from google import genai
from google.genai import types as genai_types

from app.config import (
    GEMINI_API_KEY,
    GEMINI_LANGUAGE,
    GEMINI_LIVE_MODEL,
    GEMINI_OUTPUT_RATE,
    GEMINI_VOICE,
    MCP_CONFIG_FILE,
)
from app.mcp_tools import MCPToolRouter
from app.prompt import SYSTEM_PROMPT

logger = logging.getLogger(__name__)


def _live_config(tools: list[dict]) -> genai_types.LiveConnectConfig:
    """Build the Live API session config.

    Google's built-in google_search tool runs on Google's side, so it costs no
    code here: it covers "what's in the news". Additive to the MCP
    declarations.

    url_context was dropped: Google's own docs list it as "Not supported" for
    gemini-3.1-flash-live-preview (Live API only ships Search + function
    calling for this model). It was accepted silently by the SDK, so "read me
    this page" looked wired up but never actually worked.
    """
    tools = list(tools) + [{"google_search": {}}]
    return genai_types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        system_instruction=SYSTEM_PROMPT,
        speech_config=genai_types.SpeechConfig(
            voice_config=genai_types.VoiceConfig(
                prebuilt_voice_config=genai_types.PrebuiltVoiceConfig(
                    voice_name=GEMINI_VOICE
                )
            ),
            language_code=GEMINI_LANGUAGE,
        ),
        tools=tools,
        # Transcripts of both directions drive the on-screen text.
        output_audio_transcription={},
        input_audio_transcription={},
        # Server-side VAD stays on (the default) - it is what makes barge-in
        # work: the server halts generation and sends `interrupted` itself.
        realtime_input_config=genai_types.RealtimeInputConfig(
            automatic_activity_detection=genai_types.AutomaticActivityDetection(
                disabled=False
            )
        ),
    )


async def _browser_to_model(ws, session) -> None:
    """Forward microphone audio (and typed text) from the browser to Gemini."""
    while True:
        message = await ws.receive()

        if message.get("type") == "websocket.disconnect":
            raise asyncio.CancelledError

        # Audio arrives as binary frames; anything text is a control message.
        chunk = message.get("bytes")
        if chunk:
            await session.send_realtime_input(
                audio=genai_types.Blob(data=chunk, mime_type="audio/pcm;rate=16000")
            )
            continue

        text = message.get("text")
        if text:
            try:
                payload = json.loads(text)
            except ValueError:
                continue
            if payload.get("type") == "text" and payload.get("text"):
                await session.send_client_content(
                    turns=genai_types.Content(
                        role="user",
                        parts=[genai_types.Part(text=payload["text"])],
                    )
                )


async def _model_to_browser(ws, session, router: MCPToolRouter) -> None:
    """Demultiplex Gemini Live responses and drive the browser.

    Audio goes out as binary frames; everything else is JSON, which is what
    drives the visualiser state and the on-screen transcript.
    """
    turn = 0
    speaking = False
    pcm_parts: list[bytes] = []
    pcm_bytes = 0

    # 0.5 s of mono 16-bit PCM (rate * 2 bytes * 0.5). Big enough that the
    # browser schedules a handful of buffers per turn, small enough that
    # speech starts promptly.
    block_bytes = GEMINI_OUTPUT_RATE  # == rate * 2 bytes * 0.5 s

    async def flush_audio() -> None:
        nonlocal pcm_bytes
        if pcm_parts:
            await ws.send_bytes(b"".join(pcm_parts))
            pcm_parts.clear()
            pcm_bytes = 0

    async def end_turn() -> None:
        nonlocal speaking
        if not speaking:
            return
        speaking = False
        await flush_audio()
        await ws.send_json({"type": "listening", "turn": turn})

    # session.receive() yields until a turn completes, then the generator
    # ends - hence the outer loop. The websocket dropping cancels this task
    # from run_session, so there is no exit condition here.
    while True:
        async for response in session.receive():
            # Branch 1 - tool call. Executed here, on our server.
            if response.tool_call:
                await _handle_tool_call(ws, session, router, response.tool_call)
                continue

            sc = response.server_content
            if sc is None:
                continue

            # Branch 2 - barge-in. The server detected user speech and halted
            # its own generation; drop everything not yet played.
            if sc.interrupted:
                speaking = False
                pcm_parts.clear()
                pcm_bytes = 0
                await ws.send_json({"type": "interrupted", "turn": turn})
                continue

            # Branch 3 - transcripts (model speech and user speech).
            if sc.output_transcription and sc.output_transcription.text:
                await ws.send_json(
                    {
                        "type": "transcript",
                        "role": "assistant",
                        "text": sc.output_transcription.text,
                    }
                )
            if sc.input_transcription and sc.input_transcription.text:
                await ws.send_json(
                    {
                        "type": "transcript",
                        "role": "user",
                        "text": sc.input_transcription.text,
                    }
                )

            # Branch 4 - audio chunk. Coalesce into ~0.5 s blocks.
            if response.data:
                if not speaking:
                    speaking = True
                    turn += 1
                    await ws.send_json(
                        {
                            "type": "speaking",
                            "turn": turn,
                            "sample_rate": GEMINI_OUTPUT_RATE,
                        }
                    )
                pcm_parts.append(response.data)
                pcm_bytes += len(response.data)
                if pcm_bytes >= block_bytes:
                    await flush_audio()

            # Branch 5 - explicit end of turn.
            if sc.turn_complete:
                await end_turn()

        # Generator ended without an explicit turn_complete (some SDK versions
        # just stop iterating) - close the turn so the client is not stuck.
        await end_turn()


async def _handle_tool_call(ws, session, router: MCPToolRouter, tool_call) -> None:
    """Run requested MCP tools and stream results back to the Live session."""
    responses = []
    for fc in tool_call.function_calls or []:
        await ws.send_json({"type": "tool", "name": fc.name})
        result = await router.call(fc.name, dict(fc.args or {}))
        logger.info(f"Tool {fc.name}: {str(result)[:200]}")
        responses.append(
            genai_types.FunctionResponse(id=fc.id, name=fc.name, response=result)
        )
    if responses:
        await session.send_tool_response(function_responses=responses)


async def run_session(ws) -> None:
    """Run one voice session for a connected browser."""
    if not GEMINI_API_KEY:
        await ws.send_json({"type": "error", "message": "GEMINI_API_KEY not set"})
        return

    router = MCPToolRouter()
    client = genai.Client(api_key=GEMINI_API_KEY)

    try:
        await router.connect(MCP_CONFIG_FILE)

        async with client.aio.live.connect(
            model=GEMINI_LIVE_MODEL, config=_live_config(router.gemini_tools())
        ) as session:
            await ws.send_json({"type": "ready"})
            logger.info("Voice session started")

            # Both directions run until one ends or the socket drops.
            # FIRST_COMPLETED + explicit cancel instead of gather(): cancelling
            # an async generator from outside mid-iteration floods the log with
            # "aclose(): asynchronous generator is already running".
            tasks = [
                asyncio.create_task(_browser_to_model(ws, session)),
                asyncio.create_task(_model_to_browser(ws, session, router)),
            ]
            done, pending = await asyncio.wait(
                tasks, return_when=asyncio.FIRST_COMPLETED
            )

            for task in pending:
                task.cancel()
            if pending:
                await asyncio.wait(pending)

            # Surface a real failure instead of swallowing it.
            for task in done:
                if not task.cancelled() and task.exception():
                    raise task.exception()

    except asyncio.CancelledError:
        logger.info("Voice session closed by client")
    except Exception as e:
        logger.error(f"Voice session failed: {type(e).__name__}: {e}")
        try:
            await ws.send_json({"type": "error", "message": str(e)[:200]})
        except Exception:
            pass
    finally:
        await router.aclose()
        logger.info("Voice session cleaned up")