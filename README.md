# RiiFFS photobooth backend

Express service for photo capture, FAL image generation, Lunar Blush/Pulse treatments, and QR photo delivery.

## Local development

Use Node 22. Run `npm ci`, copy `.env.example` to `.env`, set `FAL_KEY`, and run `npm run dev`. The server listens on port 8000. Run `npm test` for automated checks. Pair with the [frontend](https://github.com/DaveSeidman/riffs.photobooth.fe).

## Render deployment

Create a **Web Service** from this repository, branch `main`, Node runtime, with no root directory override:

- Build: `npm ci`
- Start: `npm start`
- Health check: `/health`
- Node version: `22`
- Choose a paid instance supporting a persistent disk (the Blueprint uses Starter).
- Mount a 1 GB persistent disk at `/var/data` and set `DATA_DIR=/var/data`.

Required environment variables:

| Variable | Value |
| --- | --- |
| `FAL_KEY` | Your FAL API key; backend secret only |
| `ALLOWED_ORIGINS` | Exact frontend HTTPS origin; comma-separated if also allowing the Render preview domain |
| `PUBLIC_PHOTO_ORIGIN` | Public HTTPS origin of this backend, no trailing slash |
| `DATA_DIR` | `/var/data` |
| `NODE_VERSION` | `22` |

`render.yaml` also sets the Lunar image model, generation timeout, and disables printing. Use it as a Render Blueprint or configure the same settings manually. Render supplies `PORT`; the server binds to `0.0.0.0`.

Verify `/health`, then configure frontend `VITE_API_URL` with this backend's origin and redeploy the frontend. Test a full camera → fragrance → generated photo → phone QR download flow over HTTPS.

## Photo storage

Set `PUBLIC_TAKEAWAY_URL=https://photobooth.lightboxlive.io/riiffs/` so QR codes open the branded frontend's `#/takeaway/:id` viewer. Historical `/takeaway/:id` links forward there. The public `/api/takeaways/:id` endpoint returns only the finished image path and download filename, and reports when composition is still pending. Leave `PUBLIC_TAKEAWAY_URL` empty to serve the standalone backend viewer during local development.

For the local 4×6 portrait printer, set `PRINT_AUTO_SUBMIT=true`, `PRINT_SERVER_URL=http://localhost:9000/print`, and match `PRINT_SERVER_TOKEN` to the printer bridge. Leave `PRINT_PREPARE_STRIPS=false` for this campaign. Each newly completed composition uploads its final 1200×1800 postcard once, after the 3D bottle and branding have been saved. The image is not converted to strips. Print receipts and immutable upload snapshots persist in `photos/.postcard-print-jobs/`; repeated composition saves and backend restarts do not resend existing jobs. Older portraits are not printed automatically. `/status` shows connection and job status. A printer upload failure does not prevent the guest from receiving their QR/download.

`PUBLIC_PHOTO_ORIGIN` remains the backend's public HTTPS origin, reachable from visitors' phones. The persistent disk keeps images across deploys; without it, QR links will break when the service restarts. Photos and uploads are excluded from Git. Files served by QR URLs are publicly accessible to anyone holding the link. Plan retention/cleanup and monitor disk capacity during the event.

Do not point this deployment at Every's photo directory. The existing Every service can be repurposed only if replacing its application is intended; a second hostname alone does not create a separate application.

## Dependency audit

At initial publication (2026-11-20), `npm audit` reports three findings: a high-severity librsvg advisory through pinned `sharp` 0.35.4 and two moderate findings through development-only `nodemon`/`minimatch`. The audit reports no available fix. Review updated package releases before event deployment; the frontend audit is clean.

## Generation review archive

New AI attempts archive the exact resized JPEG input bytes and product-reference bytes, exact prompt, shared fal request parameters, model, hashes, outcome, and timing. Records and ratings live in `DATA_DIR/reviews`, outside the public photos directory. Existing photos are listed as legacy records with their saved source; unavailable historical prompts or exact inputs are never reconstructed. Generation itself is unchanged.

Set `REVIEW_TOKEN` to a random private access code. `/api/reviews`, its image endpoints, and rating writes require `Authorization: Bearer <code>`. With no code configured the review API is disabled. Never place the code in frontend environment variables. The frontend review route is `/#/review` (including the GitHub Pages repository base path). The browser retains the entered code only for its session. Ratings guide manual prompt experiments; they do not automatically train or alter the model. Include the reviews directory in photo-data backups and retention cleanup.
