"""Teskitty configuration loaded from environment variables."""

import os

from dotenv import load_dotenv

load_dotenv()

# Server
HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", "5010"))

# Data directory (session signing secret lives here)
DATA_DIR = os.getenv("DATA_DIR", "data")
os.makedirs(DATA_DIR, exist_ok=True)

# ── Gemini Live (direct google-genai) ─────────────────────────────────
# Verified working 2026-07-30: Czech audio out, MCP tool calls firing.
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")

# All Live API models are preview - there is no GA one.
GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "gemini-3.1-flash-live-preview")

# Charon is the deepest of the prebuilt voices, closest to KITT.
GEMINI_VOICE = os.getenv("GEMINI_VOICE", "Charon")

# Czech is supported for native-audio output on the Gemini API (not on Vertex).
GEMINI_LANGUAGE = os.getenv("GEMINI_LANGUAGE", "cs-CZ")

# Audio rates, mono PCM.
#
# Output is 24 kHz, as documented. This was briefly "corrected" to 16 kHz based
# on scripts/check_duration.py comparing sample counts against a *guess* of how
# long a sentence takes to say - and the user's ear immediately caught it: at
# 16 kHz the voice was slow and deep. The "shredded speech" that prompted that
# change was never a sample-rate problem at all; it was the client flushing the
# playback queue at the start of each turn (see kitt-audio.js beginTurn).
GEMINI_INPUT_RATE = 16000
GEMINI_OUTPUT_RATE = int(os.getenv("GEMINI_OUTPUT_RATE", "24000"))


# MCP servers exposed to KITT as tools. Tools execute on this server, so no
# credentials ever reach Google.
MCP_CONFIG_FILE = os.getenv("MCP_CONFIG_FILE", "mcp_servers.json")

# ── OpenAI Realtime (alternative provider, kept from iteration 1) ─────

# Provider switch so the same backend can talk to OpenAI direct or Azure.
REALTIME_PROVIDER = os.getenv("REALTIME_PROVIDER", "openai")  # openai | azure

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")

# gpt-realtime-1.5 is GA on both OpenAI and Azure and is generally available for
# quota, unlike the 2.x preview models. Override per provider if needed.
REALTIME_MODEL = os.getenv("REALTIME_MODEL", "gpt-realtime-1.5")
REALTIME_VOICE = os.getenv("REALTIME_VOICE", "cedar")

AZURE_OPENAI_ENDPOINT = os.getenv("AZURE_OPENAI_ENDPOINT", "")
AZURE_OPENAI_API_KEY = os.getenv("AZURE_OPENAI_API_KEY", "")
AZURE_OPENAI_DEPLOYMENT = os.getenv("AZURE_OPENAI_DEPLOYMENT", "")

# ── Authentication ───────────────────────────────────────────────────
# Set both to require a login. Leave empty for open access (local dev only).
AUTH_USERNAME = os.getenv("AUTH_USERNAME", "")
AUTH_PASSWORD = os.getenv("AUTH_PASSWORD", "")

# How long a login lasts. Deliberately long: you do not want to retype
# credentials on a Tesla screen. The signing secret is persisted in DATA_DIR so
# sessions also survive container restarts.
SESSION_DAYS = int(os.getenv("SESSION_DAYS", "365"))
