# Stage 1: Build Flask Backend
FROM python:3.14-slim AS builder
WORKDIR /app
RUN python -m venv /opt/venv
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PATH="/opt/venv/bin:$PATH"
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY . . 

# Stage 2: Serve Flask Backend ans switch to non-root user
FROM python:3.14-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1
ENV PATH="/opt/venv/bin:$PATH"
ENV PYTHONPATH=/app/backend
RUN useradd --system --create-home --user-group backendappuser
COPY --from=builder /opt/venv /opt/venv
COPY --from=builder /app /app/backend
USER backendappuser
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5000/api/health', timeout=4)"
CMD ["gunicorn", "--bind", "0.0.0.0:5000", "backend.app:create_app()"]
