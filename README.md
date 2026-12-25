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

### Deployment checklist

1. Push this project to a private GitHub repository. `.env.local` is excluded by `.gitignore`; do not add credentials to Git.
2. In Render, create a Blueprint from that repository and use the root `render.yaml`. Supply `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, and a strong random `WORKER_SECRET` when prompted. Copy the resulting `https://...onrender.com` service URL.
3. In Vercel, import the same repository as a Next.js project. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_EMBEDDING_MODEL`, `PYTHON_SERVICE_URL` (the Render URL), and `WORKER_SECRET` (the exact same value as Render). Set them for Production; add Preview values only if preview deployments should access the same services.
4. Deploy the Vercel project. Add the production URL to Supabase Authentication's allowed redirect URLs and configure the site's email redirect URL. Redeploy after changing environment values.
5. Verify sign-in, `/health` on Render, PDF upload and processing, grounded chat, and deletion in the production app.

Vercel deploys Next.js projects from an imported Git repository or the Vercel CLI, and environment variable changes require a new deployment ([Vercel deployment environments](https://vercel.com/docs/deployments/environments), [Vercel environment variables](https://vercel.com/docs/environment-variables/managing-environment-variables)). Render reads the root `render.yaml` as a Blueprint and prompts for `sync: false` secrets during initial setup ([Render Blueprint specification](https://render.com/docs/blueprint-spec)).

## Email OTP signup

Signup uses Supabase Auth's built-in confirmation OTP. The browser calls `signUp`, verifies the six-digit code with `verifyOtp({ email, token, type: "email" })`, and requests a new signup email through `resend({ type: "signup", email })`. OTP expiry, one-time use, delivery and server-side throttling remain owned by Supabase Auth. No custom OTP database or SMTP secret is needed in this application.

Before enabling signup in a hosted Supabase project:

1. In **Authentication → Sign In / Providers → Email**, enable email and password sign-in and turn on **Confirm email**. Keep email auto-confirm disabled.
2. In **Authentication → Emails → Confirm signup**, use a branded HTML message with the code placeholder `{{ .Token }}`. Do not leave a confirmation-link variable in that template if you want code entry as the only signup path. A minimal message can say “Your ResearchIQ verification code is” followed by `{{ .Token }}`, then state that the code is private and expires soon.
3. In the email OTP settings, set expiry to **600 seconds** (10 minutes). Supabase's default is longer. The frontend resend timer is 60 seconds and Supabase enforces its own sending cooldown and rate limits.
4. Configure custom SMTP in **Authentication → Emails → SMTP Settings** using credentials from a transactional mail provider. Supabase's built-in SMTP is restricted to project-team email addresses and low send limits, so it is not suitable for general user registration. Keep SMTP credentials in Supabase only, never in `.env.local`, Vercel, or the browser bundle.
5. Test with an email address outside the project team, confirm the six-digit code arrives, and verify that a bad or expired code is rejected. Check the junk folder and SMTP provider delivery logs if it does not arrive.

No new application environment variables are required. Existing `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are used by the client. The server-side `SUPABASE_SERVICE_ROLE_KEY` remains private and is not involved in the OTP flow. Vercel needs the existing Supabase URL and anon key for both Production and Preview if testing there. No Render configuration or database migration is required for signup OTP.

Verification is also enforced by the server-side `requireUser` helper used by protected pages and API handlers. Signup does not navigate to the dashboard until Supabase returns a confirmed user and session. Password recovery continues to use its separate existing flow.

## Limits and verification

Scanned PDFs are detected and marked failed with a clear OCR-not-configured reason; no OCR service is silently invoked. Very large embedding jobs are synchronous within the worker endpoint, so deploy with an appropriate Render instance/timeout and add a durable queue before high-volume use. Render Free services sleep when idle, so the first request can be delayed while the instance wakes; an always-on plan removes that cold-start delay. Embeddings are grouped in requests of 24 and chunk rows are written in groups of 100. The SQL schema and worker both use 1536-dimensional Gemini embeddings; keep worker output dimensionality and schema aligned.

Local verification: `npm run typecheck` and `npm run build` passed on 2026-12-20. Live Supabase/Gemini connectivity and cloud deployment have not been verified. Apply the migrations and complete the deployment checklist before treating the production app as verified.

