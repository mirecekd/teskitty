"""Teskitty - Tesla in-car voice assistant (KITT over Gemini Live)."""

import logging
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app import voice

from app.auth import (
    COOKIE_NAME,
    SESSION_MAX_AGE,
    AuthMiddleware,
    create_session_token,
    is_auth_enabled,
    is_authorised,
    verify_credentials,
)

from app.config import HOST, PORT


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Teskitty", description="Tesla in-car voice assistant")

# Cookie auth, so the app can safely be published to the internet.
app.add_middleware(AuthMiddleware)

static_dir = Path(__file__).parent.parent / "static"
app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")


@app.get("/")
async def index():
    """Main KITT screen - the one the car uses."""
    return FileResponse(str(static_dir / "index.html"))


@app.get("/voicetest")
async def voicetest():
    """Voice debugging harness, deliberately not linked from anywhere.

    Shows every control frame plus audio timing, and can be driven by typing, so
    the whole chain is testable without a microphone and without the car. Still
    behind the same login - an unguessable URL is not a security measure, just
    protection against tapping it by mistake while driving.
    """
    return FileResponse(str(static_dir / "voicetest.html"))


@app.get("/health")
async def health():
    return {"status": "ok", "service": "teskitty"}


# ── Authentication ───────────────────────────────────────────────────


@app.get("/login")
async def login_page():
    if not is_auth_enabled():
        return RedirectResponse("/")
    return FileResponse(str(static_dir / "login.html"))


@app.post("/login")
async def login(request: Request):
    """Verify credentials and set a long-lived session cookie.

    The cookie is intentionally long-lived and the signing secret is persisted,
    so you log in once per car and not again after every restart.
    """
    if not is_auth_enabled():
        return RedirectResponse("/", status_code=302)

    form = await request.form()
    username = str(form.get("username", ""))
    password = str(form.get("password", ""))

    if not verify_credentials(username, password):
        logger.warning(f"Failed login attempt for '{username}'")
        return RedirectResponse("/login?error=1", status_code=302)

    next_url = request.query_params.get("next", "/")
    if not next_url.startswith("/"):
        next_url = "/"  # never redirect off-site

    response = RedirectResponse(next_url, status_code=302)
    response.set_cookie(
        key=COOKIE_NAME,
        value=create_session_token(username),
        max_age=SESSION_MAX_AGE,
        httponly=True,
        # secure=True would block plain-HTTP testing on the LAN; the public
        # deployment is HTTPS-only anyway via the reverse proxy.
        secure=False,
        samesite="lax",
    )
    logger.info(f"User '{username}' logged in")
    return response


@app.get("/logout")
async def logout():
    response = RedirectResponse("/login")
    response.delete_cookie(COOKIE_NAME)
    return response


# ── Voice ────────────────────────────────────────────────────────────


@app.websocket("/ws/voice")
async def ws_voice(ws: WebSocket):
    """Full-duplex audio bridge between the car and Gemini Live.

    Audio is relayed rather than sent straight to Google, because the MCP tools
    execute here - that is what keeps credentials on this server.
    """
    # Checked here rather than in the middleware: BaseHTTPMiddleware never sees
    # the websocket scope, so without this the socket would be wide open and
    # anyone could spend the model quota.
    if not is_authorised(ws):
        await ws.close(code=1008)
        logger.warning("Unauthenticated WebSocket rejected")
        return

    await ws.accept()
    await voice.run_session(ws)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host=HOST, port=PORT, reload=True)