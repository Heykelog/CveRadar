# cve-projesi

Vite + React uygulaması konteynerleştirildi; üretimde statik olarak NGINX üzerinden servis edilir ve NVD istekleri için ayrı bir Node proxy bulunur.

## Docker ile çalıştırma

- Çoklu servis (frontend + NVD proxy):  
  `docker compose up --build`
- Uygulama: http://localhost:8080
- API proxy servisi (iç ağ): http://api:3000

## Docker dosyaları

- `Dockerfile`: Node ile build, NGINX ile servis eden çok-aşamalı imaj (frontend).
- `Dockerfile.api`: Harici bağımlılık istemeyen hafif NVD proxy (Node 20).
- `nginx.conf`: SPA için `index.html` fallback, `/api/*` isteklerini `api:3000` servisine yönlendirir.
- `.dockerignore`: Gereksiz dosyaları imaj dışında tutar.
- `docker-compose.yml`:
  - `web`: 8080:80, NGINX üzerinden statik frontend + API proxy yönlendirmesi
  - `api`: 3000, NVD’ye giden istekleri ileten hafif Node proxy

## Konfigürasyon

- Env (frontend build-time):
  - `VITE_API_BASE` (varsayılan `/api/nvd`)
  - `VITE_POLL_INTERVAL_MIN` (varsayılan `60`)
  - `VITE_FULL_SYNC_DAYS` (varsayılan `30`)
- Env (api runtime):
  - `PORT` (varsayılan `3000`)
  - `NVD_BASE` (varsayılan `https://services.nvd.nist.gov`)
  - `NVD_API_KEY` (opsiyonel, NVD rate limit / 403 sorunları için önerilir)

## Davranış

- Ön uç, NVD çağrılarını `/api/nvd/...` üzerinden proxy’ye iletir; prod’da CORS sorunu olmaz.
- Canlı izleme varsayılan kapalı; açılırsa kontrol aralığı `VITE_POLL_INTERVAL_MIN` ile ayarlanır (default 60dk).
- Her yıl için veri seti IndexedDB’de tutulur; `VITE_FULL_SYNC_DAYS` eşiği (default 30 gün) aşıldığında otomatik tam senkron tetiklenir.
