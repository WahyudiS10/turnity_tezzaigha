# syntax=docker/dockerfile:1.7

# ---------- Base ----------
FROM python:3.11-slim AS base

WORKDIR /app

# System packages (needed for some native wheels)
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc g++ libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# ---------- Deps (cache layer) ----------
COPY backend/requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# ---------- App ----------
COPY backend/ .

# Create non-root user
RUN useradd -m appuser && chown -R appuser:appuser /app
USER appuser

# Render Web Service uses PORT 8080
ENV PORT=8080
EXPOSE 8080

# Start server (0.0.0.0 required in containers)
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1"]
