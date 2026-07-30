"""Cookie-based login so the app can be exposed to the internet.

Derived from the approach in mirecekd/sonic2life, with one important change:
that version generates the signing secret on every process start, so every
container restart logs you out. Here the secret is persisted to disk, which is
what makes the session survive restarts - the whole point of not having to
retype credentials on a Tesla screen.

Single user, credentials from environment variables.
"""

import hashlib
import hmac
import logging
import os
import secrets
import time

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse

from app.config import AUTH_PASSWORD, AUTH_USERNAME, DATA_DIR, SESSION_DAYS

logger = logging.getLogger(__name__)

COOKIE_NAME = "teskitty_session"
SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60

# Paths reachable without a session.
PUBLIC_PATHS = ["/static/", "/login", "/health", "/favicon.ico"]

# Paths that should answer 401 JSON instead of redirecting to the login page.
API_PATHS = ["/api/", "/ws"]

_SECRET_FILE = os.path.join(DATA_DIR, ".session_secret")


def _load_or_create_secret() -> str:
    """Read the signing secret from disk, creating it on first run.

    Persisting it is deliberate: a fresh secret on every start would invalidate
    all cookies, forcing a new login in the car after each restart or redeploy.
    """
    try:
        if os.path.exists(_SECRET_FILE):
            secret = open(_SECRET_FILE, encoding="utf-8").read().strip()
            if secret:
                return secret
    except OSError as e:
        logger.warning(f"Could not read session secret, generating a new one: {e}")

    secret = secrets.token_hex(32)
    try:
        with open(_SECRET_FILE, "w", encoding="utf-8") as f:
            f.write(secret)
        os.chmod(_SECRET_FILE, 0o600)
        logger.info("New session secret generated and stored")
    except OSError as e:
        # Still usable, but sessions will not survive a restart.
        logger.warning(f"Could not persist session secret: {e}")
    return secret


_SESSION_SECRET = _load_or_create_secret()


def is_auth_enabled() -> bool:
    return bool(AUTH_USERNAME and AUTH_PASSWORD)


def create_session_token(username: str) -> str:
    """Build a signed token carrying the username and issue time."""
    payload = f"{username}:{int(time.time())}"
    signature = hmac.new(
        _SESSION_SECRET.encode(), payload.encode(), hashlib.sha256
    ).hexdigest()
    return f"{payload}:{signature}"


def verify_session_token(token: str) -> bool:
    try:
        username, timestamp_str, signature = token.split(":")
        payload = f"{username}:{timestamp_str}"
        expected = hmac.new(
            _SESSION_SECRET.encode(), payload.encode(), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return False
        return time.time() - int(timestamp_str) <= SESSION_MAX_AGE
    except (ValueError, TypeError):
        return False


def verify_credentials(username: str, password: str) -> bool:
    if not is_auth_enabled():
        return True
    # compare_digest on both fields so a wrong username costs the same time.
    return hmac.compare_digest(username, AUTH_USERNAME) and hmac.compare_digest(
        password, AUTH_PASSWORD
    )


def is_authorised(request) -> bool:
    """Check the session cookie on a request or a WebSocket.

    WebSockets need this explicitly: BaseHTTPMiddleware only sees the "http"
    scope, so a "websocket" scope slips past AuthMiddleware entirely. Without
    this check /ws/voice would be open to the internet and anyone could burn the
    model quota.
    """
    if not is_auth_enabled():
        return True
    token = request.cookies.get(COOKIE_NAME)
    return bool(token and verify_session_token(token))


class AuthMiddleware(BaseHTTPMiddleware):

    """Require a valid session cookie on everything except PUBLIC_PATHS."""

    async def dispatch(self, request: Request, call_next):
        if not is_auth_enabled():
            return await call_next(request)

        path = request.url.path

        if any(path.startswith(p) for p in PUBLIC_PATHS):
            return await call_next(request)

        token = request.cookies.get(COOKIE_NAME)
        if token and verify_session_token(token):
            return await call_next(request)

        if any(path.startswith(p) for p in API_PATHS):
            return JSONResponse({"error": "Authentication required"}, status_code=401)

        return RedirectResponse(f"/login?next={path}")
