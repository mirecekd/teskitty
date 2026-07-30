FROM python:3.12-slim

WORKDIR /app

# openssl is the only system dependency: it generates the self-signed
# certificate for USE_HTTPS mode. The aiortc and PyAV wheels ship their own
# bundled ffmpeg, opus and srtp, so no libav* packages are needed here.
# Do not pin versioned libav* packages - their soname suffixes differ between
# Debian releases and break the build. Both amd64 and arm64 have prebuilt
# wheels, so nothing compiles.
RUN apt-get update && \
    apt-get install -y --no-install-recommends openssl && \
    rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/
COPY static/ ./static/
COPY healthcheck.py .
# Baked in as a default; compose mounts over it so the server list can be
# changed without a rebuild.
COPY mcp_servers.json .

COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

RUN mkdir -p /app/data/diag /app/certs

EXPOSE 5010

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
    CMD ["python", "healthcheck.py"]

ENTRYPOINT ["docker-entrypoint.sh"]
