"""Container healthcheck. Follows USE_HTTPS and ignores the self-signed cert."""

import os
import ssl
import sys
import urllib.request

port = os.environ.get("PORT", "5010")
https = os.environ.get("USE_HTTPS", "false").lower() == "true"

scheme = "https" if https else "http"
url = f"{scheme}://localhost:{port}/health"

# The certificate is self-signed, so verification would always fail here.
ctx = ssl._create_unverified_context() if https else None

try:
    urllib.request.urlopen(url, context=ctx, timeout=4)
except Exception as e:
    print(f"healthcheck failed for {url}: {e}")
    sys.exit(1)
