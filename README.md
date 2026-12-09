# 🔎 Turnity-Tezzaigha — Open-Source Plagiarism Checker

> Arsitektur monorepo: **Frontend statis (GitHub Pages)** + **Backend FastAPI (Hugging Face Spaces / Render)** + **PostgreSQL + pgvector (Supabase / Neon)**.
> 100% open-source, siap deploy di layanan gratis tanpa VPS.

---

## Struktur Monorepo

```
turnity_tezzaigha/
├── .github/workflows/
│   └── deploy-frontend.yml          # CI → GitHub Pages
├── .gitignore
├── docker-compose.yml               # Local dev (Postgres + API)
├── frontend/
│   ├── CNAME                        # Template domain kustom (edit ini!)
│   ├── index.html                  # UI utama (Tailwind CDN + Vanilla JS)
│   └── app.js                      # Logika frontend
├── backend/
│   ├── Dockerfile                  # Build untuk HF Spaces / Render
│   ├── README.md                   # Metadata HF Spaces
│   ├── .env.example
│   ├── .dockerignore
│   ├── config.py                   # Settings & env loader
│   ├── database.py                 # SQLAlchemy session
│   ├── main.py                     # FastAPI app + endpoints
│   ├── aggregator.py               # OpenAlex / S2 / Crossref / Crawl
│   ├── matcher.py                  # TF-IDF + Cosine + N-gram
│   ├── document_processor.py       # Ekstrak PDF / DOCX / TXT
│   ├── models.py                   # DB models + pgvector
│   ├── oai_pmh.py                  # OAI-PMH harvester
│   ├── schemas.py                  # Pydantic schemas
│   ├── schema.sql                  # Skema SQL (Supabase/Neon)
│   └── requirements.txt
└── README.md
```

---

## 1. Deploy Frontend (GitHub Pages + Custom Domain)

### 1.1 Push ke GitHub
```bash
cd turnityn_tezzaigha
git add .
git commit -m "init: monorepo plagiarism checker"
git push origin main
```

### 1.2 Aktifkan GitHub Pages
1. Di repo GitHub: **Settings → Pages**.
2. **Build and deployment → Source**: pilih *Deploy from a branch*.
3. **Branch**: `main`, **Folder**: `frontend/` → *Save*.
4. GitHub akan deploy otomatis setiap `push` ke branch `main` (juga oleh workflow `.github/workflows/deploy-frontend.yml`).
5. URL default: `https://<username>.github.io/turnityn_tezzaigha/`

### 1.3 Hubungkan Custom Domain
1. Edit file `frontend/CNAME` → isi `plagiarism.yourdomain.com` (atau subdomain lain).
2. `git commit -m "CNAME: set custom domain" && git push`.
3. Di registrar domain Anda, buat record DNS:
   - **Opsi A (CNAME, direkomendasikan untuk subdomain):**
     ```
     CNAME  plagiarism.yourdomain.com  @  <username>.github.io
     ```
   - **Opsi B (A record, jika root domain):** arahkan 4 A records ke IP GitHub:
     ```
     A  @  185.199.108.153
     A  @  185.199.109.153
     A  @  185.199.110.153
     A  @  185.199.111.153
     ```
4. Tunggu 5–30 menit untuk propagasi. GitHub Pages otomatis meng-issu SSL.

> ⚠️ **Penting:** setelah domain aktif, edit `frontend/index.html` → blok `window.APP_CONFIG` → ganti `API_BASE_URL` dengan URL backend Anda (lihat §2).

---

## 2. Deploy Backend (Hugging Face Spaces / Render)

### 2.1 Hugging Face Spaces (gratis, 2 vCPU, 16 GB RAM)
1. `huggingface.co/spaces → New Space`.
2. **Repo name**: `turnity-backend`.
3. **Hardware**: *CPU basic* (2 vCPU, 16GB) — gratis.
4. **Resource: Docker** → Hugging Face akan baca `backend/README.md` (metadata HF) + `backend/Dockerfile`.
   - Karena repo Anda monorepo, atur **root folder** Space ke `backend/`.
   - Alternatif: clone repo ke Space lalu `COPY backend/ /app` (Dockerfile sudah handle ini).
5. Tambahkan **Environment Variables** di Space → *Settings → Variables and secrets*:
   ```
   DATABASE_URL = postgresql+psycopg2://<user>:<pass>@<host>:5432/<db>?sslmode=require
   CORS_ORIGINS = https://yourname.github.io,https://plagiarism.yourdomain.com
   ADMIN_PASSWORD = <password-admin-anda>
   SECRET_KEY = <random-string-panjang>
   ```
6. Build & deploy. URL final: `https://<username>-turnity-backend.hf.space`.

### 2.2 Render (alternatif, Free Web Service)
1. `render.com → New → Web Service`.
2. **Runtime: Docker** → render akan pakai `backend/Dockerfile`.
3. Set **Root Directory** ke `backend/`.
4. Environment variables sama seperti di atas.
5. Port `7860` → map ke public port Render.
6. URL: `https://turnity-backend.onrender.com`.

> **Catatan free tier**: Render sleep setelah 15 menit idle; gunakan *warmup* atau upgrade ke paid jika perlu.

---

## 3. Basis Data (Supabase / Neon)

### 3.1 Supabase
1. Buat project di `supabase.com`.
2. Di **SQL Editor**, jalankan seluruh isi `backend/schema.sql`.
3. Di **Settings → Database → Connection string**, salin URL Postgres:
   ```
   postgresql://postgres.[ref]:[password]@db.[region].supabase.co:5432/postgres
   ```
4. Ubah ke SQLAlchemy style:
   ```
   postgresql+psycopg2://postgres.[ref]:[password]@db.[region].supabase.co:5432/postgres?sslmode=require
   ```
5. Masukkan ke env backend sebagai `DATABASE_URL`.

### 3.2 Neon
1. Buat project di `neon.tech`.
2. Di **Dashboard → Connect → PSQL**, salin connection string.
3. Jalankan `schema.sql` via Neon SQL Editor.
4. Sama seperti Supabase, ubah prefix jadi `postgresql+psycopg2://`.

---

## 4. Koneksi Frontend ↔ Backend

Setelah backend live, edit `frontend/index.html`:
```js
window.APP_CONFIG = {
    API_BASE_URL: 'https://<username>-turnity-backend.hf.space',  // ← ganti
    CUSTOM_DOMAIN: 'plagiarism.yourdomain.com',
    ADMIN_PASSWORD_HASH: '',   // opsional; backend verify via /api/admin/auth
    MAX_FILE_SIZE: 10 * 1024 * 1024,
    SUPPORTED_TYPES: ['application/pdf', '...docx...', 'text/plain'],
};
```
Commit & push → GitHub Pages auto-redeploy.

---

## 5. Konfigurasi Backend

### `.env` (lokal) atau env vars (deploy)
| Var | Default | Keterangan |
|-----|---------|-----------|
| `DATABASE_URL` | `postgresql+psycopg2://...` | Koneksi Postgres/Supabase/Neon |
| `CORS_ORIGINS` | (GitHub Pages URL) | Daftar origin yang diizinkan |
| `ADMIN_PASSWORD` | `admin-secret-change-me` | Password tab Admin |
| `SECRET_KEY` | (random) | Kunci JWT admin |
| `MIN_SIMILARITY_PCT` | `15` | Ambang minimal skor kemiripan |
| `TOP_K_SOURCES` | `10` | Jumlah sumber top yang ditampilkan |
| `SHINGLE_N` | `3` | Ukuran N-gram shingling |

### Endpoint utama
- `GET /api/health`
- `POST /api/check` — form: `text`, `file`, `check_local`, `check_web`, `sensitivity`
- `POST /api/admin/auth` — auth
- `POST /api/admin/documents` — upload
- `GET  /api/admin/documents` — list
- `DELETE /api/admin/documents/{id}`
- `POST /api/admin/oai-pmh/harvest`

---

## 6. Run Lokal (Dev)

```bash
# 1. Database (Postgres + pgvector)
docker compose up -d db

# 2. Jalankan skema SQL
psql "$DATABASE_URL" < backend/schema.sql

# 3. Backend
cd backend
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # edit DATABASE_URL
uvicorn main:app --reload --port 8080

# 4. Frontend
cd frontend
python -m http.server 5500
# Buka http://localhost:5500
```

---

## 7. Catatan Legal & Teknis

- **OpenAlex**: API key opsional (free untuk basic).
- **Semantic Scholar**: `x-api-key` meningkatkan rate limit.
- **Crossref**: daftarkan `CROSSREF_MAILTO` di `crossref.org/register`.
- **Common Crawl**: index publik, tanpa key.
- Semua 4 sumber **tidak memerlukan VPS** — cukup HTTP keluar dari container Anda.
- **pgvector**: wajib untuk penyimpanan embedding; tanpa extension, chunk tetap disimpan tapi ANN search tidak aktif.

---

## 8. Roadmap / Ideas
- [ ] OAI-PMH harvester otomatis (cron).
- [ ] Integrasi sentence-transformers di GPU Spaces.
- [ ] Multi-tenancy & audit log.
- [ ] UI dark mode toggle (sudah ada skeleton).
- [ ] PDF report download (pandok / weasyprint).
