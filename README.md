# ResearchIQ

ResearchIQ is a Next.js research workspace with Supabase authentication/storage/Postgres + pgvector, Gemini-grounded question answering, and a FastAPI PDF indexing worker.

## Architecture and data flow

1. The authenticated browser uploads PDFs to a private Supabase Storage bucket through the Next.js API. Per-user storage paths, file type, count, and size are checked.
2. Next.js records the paper and processing job, then submits an authenticated job to the worker.
3. The worker downloads the owned PDF, extracts text page-by-page with PyMuPDF, cleans and overlaps chunks, embeds each chunk with Gemini `gemini-embedding-001` at 1536 dimensions, and persists page references + vectors in `document_chunks`.
4. Chat embeds the query, calls the security-invoker `match_document_chunks` SQL function (which scopes results to `auth.uid()` and completed papers), filters weak matches, and asks Gemini to answer from the retrieved excerpts. Citation metadata is persisted with the answer.
5. Summary, extraction, comparison and explanation APIs retrieve paper-scoped chunks and instruct Gemini to cite evidence and mark missing information.

## Setup

Requirements: Node.js 20.9+, Python 3.11+, a Supabase project (Auth, Storage, Postgres), and a Gemini API key.

1. Copy `.env.example` to `.env.local` and configure the Supabase URL/anon key, server service role key, Gemini key, worker secret and worker URL.
2. Apply migrations `202612200001` through `202612200008`, in filename order, in the Supabase SQL editor. If your project already has the earlier migrations, apply only migrations `202612200007` and `202612200008` if they are not already installed. Configure Supabase email confirmation and redirect URLs for localhost and the deployed app.
3. Install and run Next.js: `npm ci`, `npm run dev`.
4. Install the worker: `python -m venv .venv`; activate it; `pip install -r worker/requirements.txt`; set worker environment variables; `uvicorn main:app --app-dir worker --host 0.0.0.0 --port 8000`.

The worker is deliberately separate from Vercel request execution so PDF extraction and embedding do not depend on serverless request duration. Worker endpoints use `X-Worker-Secret`; set the same high-entropy value in both services. In production, deploy the worker first on Render using the root `render.yaml` Blueprint, then set the worker's Supabase URL, service role, Gemini key and worker secret in Render. Deploy the Next.js app on Vercel and set the worker URL and matching secret there. Confirm the worker's `/health` endpoint returns successfully before trying uploads.

## Environment variables

- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`: browser-safe Supabase project settings.
- `NEXT_PUBLIC_SITE_URL`: canonical app URL used by password recovery redirects (set to the deployed Vercel URL in production).
- `SUPABASE_SERVICE_ROLE_KEY`: server/worker only; never expose to browser or commit.
- `GEMINI_API_KEY`: server/worker only.
- `GEMINI_MODEL`, `GEMINI_EMBEDDING_MODEL`: model names, with defaults in the app.
- `PYTHON_SERVICE_URL`, `WORKER_SECRET`: Next.js-to-worker endpoint and shared secret.
- `MAX_UPLOAD_MB`: server-side upload bound (default 50).
- Worker also accepts `SUPABASE_URL`.

## Email OTP delivery

Signup OTPs are generated and verified by Supabase Auth. The existing FastAPI worker receives Supabase's signed Send Email Hook and sends the OTP through Gmail SMTP using Python's standard library. This avoids a second Flask application and any extra Python mail package. Use a Gmail app password, never the normal account password. Gmail has sending limits, so this free setup is for development and low-volume use.

1. In the Google account used as the sender, turn on two-step verification and create an app password. Put the sender address in `SMTP_USERNAME` and `SMTP_FROM_EMAIL`, and the app password in `SMTP_PASSWORD` in Render's worker environment. Keep `SMTP_HOST=smtp.gmail.com`, port `587`, TLS `true`, and SSL `false`.
2. In Render, add `SUPABASE_AUTH_HOOK_SECRET` after creating the Send Email hook in Supabase. Keep SMTP and hook secrets only in Render. The values in `.env.example` are names and defaults, not credentials.
3. In Supabase, open **Authentication → Hooks**, add an HTTPS **Send Email** hook pointing to `https://<your-render-service>/auth/send-email-hook`, generate a signing secret, and use the same secret in Render. The hook checks Supabase's signed request before reading the generated OTP.
4. In **Authentication → Sign In / Providers → Email**, keep email signups and **Confirm email** enabled. Set the OTP length to 6 and set an expiry that matches your desired policy. Add your local and Vercel URLs under the allowed redirect URLs.
5. Redeploy the Render worker, then test signup with an email you can access. Supabase's resend cooldown and OTP expiry remain enforced by Supabase Auth.

The hook sends the Supabase-generated code for signup. Other Supabase auth email actions use Supabase's signed token hash link so password recovery continues to use its existing link flow. Do not log the hook payload because it contains active verification material.

### Deployment checklist

1. Push this project to a private GitHub repository. `.env.local` is excluded by `.gitignore`; do not add credentials to Git.
2. In Render, create a Blueprint from that repository and use the root `render.yaml`. Supply `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, and a strong random `WORKER_SECRET` when prompted. Copy the resulting `https://...onrender.com` service URL.
3. In Vercel, import the same repository as a Next.js project. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_EMBEDDING_MODEL`, `PYTHON_SERVICE_URL` (the Render URL), and `WORKER_SECRET` (the exact same value as Render). Set them for Production; add Preview values only if preview deployments should access the same services.
4. Deploy the Vercel project. Add the production URL to Supabase Authentication's allowed redirect URLs and configure the site's email redirect URL. Redeploy after changing environment values.
5. Verify sign-in, `/health` on Render, PDF upload and processing, grounded chat, and deletion in the production app.

Vercel deploys Next.js projects from an imported Git repository or the Vercel CLI, and environment variable changes require a new deployment ([Vercel deployment environments](https://vercel.com/docs/deployments/environments), [Vercel environment variables](https://vercel.com/docs/environment-variables/managing-environment-variables)). Render reads the root `render.yaml` as a Blueprint and prompts for `sync: false` secrets during initial setup ([Render Blueprint specification](https://render.com/docs/blueprint-spec)).

## Limits and verification

Scanned PDFs are detected and marked failed with a clear OCR-not-configured reason; no OCR service is silently invoked. Very large embedding jobs are synchronous within the worker endpoint, so deploy with an appropriate Render instance/timeout and add a durable queue before high-volume use. Render Free services sleep when idle, so the first request can be delayed while the instance wakes; an always-on plan removes that cold-start delay. Embeddings are grouped in requests of 24 and chunk rows are written in groups of 100. The SQL schema and worker both use 1536-dimensional Gemini embeddings; keep worker output dimensionality and schema aligned.

Local verification: `npm run typecheck` and `npm run build` passed on 2026-12-20. Live Supabase/Gemini connectivity and cloud deployment have not been verified. Apply the migrations and complete the deployment checklist before treating the production app as verified.

