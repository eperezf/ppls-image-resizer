# Pisapapeles Lambda Image Resizer

Makes the image sizes for Pisapapeles.net. WordPress (the S3 Uploads stream wrapper) calls the function URL with the uploaded object's `Key`; the function reads the image from Cloudflare R2, writes each size next to it as `name-WIDTHxHEIGHT.ext`, and removes location data from the original. It uses [sharp](https://sharp.pixelplumbing.com).

- JPEG and PNG sizes also get a WebP copy, named after the size file plus `.webp` (`photo-370x247.jpg.webp`), and the full image gets one too (`photo.jpg.webp`).
- JPEG, PNG and WebP are resized. Sizes keep the original's format, are never wider than the original (cropped sizes of very short images are enlarged in height, because the theme expects them), follow the EXIF rotation, and carry no metadata (sharp strips EXIF, GPS included).
- Originals get their GPS EXIF block blanked in place and any XMP packet with GPS tags removed or blanked (`gps.mjs`). The image data is not re-encoded and other EXIF fields stay.
- The size list must match `neopaper_image_sizes()` in the theme (`inc/images.php`).

## Requirements

- AWS Lambda, runtime `nodejs26.x`, handler `index.handler`, with a function URL
- R2 bucket and access credentials, set as the environment variables `ACCOUNT_ID`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY` and `BUCKET_NAME`
- Optional but recommended: `TRIGGER_SECRET`. When set, calls must send it in the `x-resizer-secret` header, or they get 403. Make WordPress send the header before setting it.

## Development

```sh
npm install
npm test          # unit tests, with a fake bucket
npm start         # runs event.json against the real bucket, using .env
```

## Deploy

Pushing to `master` deploys through GitHub Actions (`.github/workflows/deploy.yml`), which can also be run by hand from the Actions tab. It assumes an IAM role with OIDC and replaces only the code: the runtime (`nodejs26.x`), architecture (x86_64) and environment variables are set on the function, and the workflow stops if the runtime or architecture don't match.

To deploy by hand:

1. `npm run bundle` builds `function.zip` with sharp's Linux x64 binaries. For an arm64 function, run `LAMBDA_ARCH=arm64 npm run bundle`.
2. Upload `function.zip` to the Lambda function.
3. Make sure the runtime is `nodejs26.x` and the architecture matches the bundle.

The AWS SDK is not bundled: the Lambda Node.js runtime provides it. sharp runs faster with more memory (1536 MB gives about 12× the CPU of 128 MB).
