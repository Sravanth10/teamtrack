# Cached Build Team logos

Build Team logo metadata contains only a short HTTPS URL. Image bytes live in the public `build-team-logos` Supabase Storage bucket, so repeated workspace queries no longer transfer embedded base64 images.

The supervisor uploader accepts PNG, JPEG and WebP inputs up to 5 MB. It preserves aspect ratio, resizes to at most 256 pixels and encodes a small image before uploading. The bucket enforces a 200 KB per-file limit and allows only raster-image MIME types. Each upload uses a new UUID filename and `cacheControl: 31536000`; replacements therefore get a fresh URL without waiting for an old cached image to expire.

Only approved supervisors who completed first-login onboarding can upload or remove logos, under a folder matching an existing Build Team ID. Public image downloads are available without authentication because logos are branding assets. Object updates are not allowed; replacement uploads create a new file. A successfully replaced, previously managed image is cleaned up. Failed metadata saves remove a new object only when it is confirmed not to be referenced by the database.

Migration 039 creates the bucket and policies and prevents new embedded/oversized logo references from being saved. The existing Stellar logo was migrated from a 1,898,710-byte embedded value to a 16,807-byte PNG and a 160-byte URL. Original image data and migration receipts are backed up privately under `.private/logo-migration/`.

The migrated current logo works with the existing live renderer immediately. The new upload/compression workflow is in the local frontend and must be deployed before changing logos through the production site; the old frontend's embedded-image writes are now rejected.

Verification:

```powershell
npm run test:logos
node --test tests/absence-reporting-ui.test.js
npm run build
```

Keep the public bucket limited to branding images. Do not use it for employee documents or leave records.
