FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /srv

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

# 不用 root 跑
RUN useradd --create-home --uid 10001 mywallet
USER mywallet

EXPOSE 8080

# --proxy-headers：Fly.io 在前面做 TLS 終結，沒有它 authlib 產生的
# redirect_uri 會變成 http，跟 Google Console 登記的對不起來。
CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", "--port", "8080", \
     "--proxy-headers", "--forwarded-allow-ips", "*"]
