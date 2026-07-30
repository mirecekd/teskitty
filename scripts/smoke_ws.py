"""Smoke test the /ws/voice bridge end to end against a running server.

Sends a text control frame instead of microphone audio - that is enough to prove
the whole chain works: WebSocket -> BidiAgent -> Gemini Live -> audio frames
back. Mic capture itself can only be tested in the car.

Run the server first, then:  .venv/bin/python scripts/smoke_ws.py
"""

import asyncio
import json
import os
import sys

import websockets

URL = os.getenv("SMOKE_WS_URL", "ws://127.0.0.1:5010/ws/voice")

# Asking for something it cannot know forces a tool call, so one run verifies
# audio, Czech output and MCP tools at once.
PROMPT = os.getenv(
    "SMOKE_PROMPT",
    "Pouzij nastroj a zjisti, v jakych AWS regionech je dostupny Bedrock.",
)


async def main() -> int:
    print(f"connecting to {URL}")
    audio_bytes = 0
    control = []
    tools_used = []

    try:
        async with websockets.connect(URL, max_size=None) as ws:
            await ws.send(json.dumps({"type": "text", "text": PROMPT}))


            try:
                async with asyncio.timeout(40):
                    async for message in ws:
                        if isinstance(message, bytes):
                            audio_bytes += len(message)
                        else:
                            payload = json.loads(message)
                            kind = payload.get("type")
                            control.append(kind)
                            print(f"  control: {payload}")
                            if kind == "tool":
                                tools_used.append(payload.get("name"))
                            if kind == "error":
                                break

                            # One full turn is enough.
                            if payload.get("type") == "listening" and audio_bytes:
                                break
            except TimeoutError:
                print("  (timeout)")
    except Exception as e:
        print(f"FAIL connect: {type(e).__name__}: {e}")
        return 1

    print(f"\naudio bytes : {audio_bytes}")
    print(f"control     : {control}")
    print(f"tools used  : {tools_used or 'none'}")

    if "error" in control:
        print("VERDICT: FAIL - server reported an error")
        return 1
    if audio_bytes == 0:
        print("VERDICT: FAIL - no audio came back")
        return 1
    if not tools_used:
        print("VERDICT: PARTIAL - audio works but no MCP tool fired")
        return 1
    print("VERDICT: OK - audio and MCP tools both work")
    return 0



if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
