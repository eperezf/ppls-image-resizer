import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { stripGps } from './gps.mjs';

const S3 = new S3Client({
	region: 'auto',
	endpoint: `https://${process.env.ACCOUNT_ID}.r2.cloudflarestorage.com`,
	credentials: {
		accessKeyId: process.env.ACCESS_KEY_ID,
		secretAccessKey: process.env.SECRET_ACCESS_KEY,
	},
});
const Bucket = process.env.BUCKET_NAME;

// Keep in sync with neopaper_image_sizes() in the theme (inc/images.php).
const resolutions = [
	{ width: 370, height: 247 }, // 33% Landscape
	{ width: 585, height: 293 }, // 50% Landscape Half Height
	{ width: 770, height: 513 }, // 66% Landscape
	{ width: 1155, height: 770 }, // 100% Landscape
	{ width: 1170, height: 585 }, // Screen Landscape Small
	{ width: 1500, height: 750 }, // Screen Landscape
	{ width: 293, height: 293 }, // 25% Square
	{ width: 390, height: 390 }, // 33% Square
	{ width: 585, height: 585 }, // 50% Square
	{ width: 900, height: 900 }, // 66% Square
	{ width: 370, height: 490 }, // 33% Portrait
	{ width: 585, height: 775 }, // 50% Portrait
	{ width: 770, height: 1020 }, // 66% Portrait
	{ width: 293, height: null }, // 25%
	{ width: 770, height: null }, // 50%
	{ width: 1400, height: null }, // 66%
];

// SVG is out: sharp can't write it back as SVG.
const allowedExtensions = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

const reply = (statusCode, body) => ({ statusCode, body: JSON.stringify(body) });

export const handler = async (event) => {
	let Key;
	try {
		// Function URLs base64-encode some bodies; filenames may hold non-ASCII characters, so decode as UTF-8.
		const body = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
		Key = JSON.parse(body).Key;
	} catch {
		return reply(400, { error: 'Body must be JSON with a Key' });
	}

	const match = /^(.*)(\.[0-9a-z]+)$/i.exec(Key ?? '');
	// The theme expects lowercase extensions in the size filenames (inc/images.php).
	const extension = match?.[2].toLowerCase();
	if (!allowedExtensions.includes(extension)) {
		return reply(400, { error: `Not a resizable image: ${Key}` });
	}
	const base = match[1];

	console.time(`Process ${Key}`);

	let original;
	try {
		original = await S3.send(new GetObjectCommand({ Bucket, Key }));
	} catch (error) {
		console.error(error);
		return error.name === 'NoSuchKey' ? reply(404, { error: `No such key: ${Key}` }) : reply(502, { error: 'Could not read the image' });
	}
	let input = Buffer.from(await original.Body.transformToByteArray());

	// The original is served as is, so it must not carry the camera's location.
	const gps = stripGps(input);
	let gpsRemoved = false;
	if (gps.changed) {
		input = gps.buffer;
		try {
			await S3.send(
				new PutObjectCommand({
					Bucket,
					Key,
					Body: input,
					ContentType: original.ContentType,
					CacheControl: original.CacheControl,
				}),
			);
			gpsRemoved = true;
			console.log(`Removed location data from ${Key}`);
		} catch (error) {
			// The sizes carry no metadata anyway, so they still get made.
			console.error(`Could not rewrite ${Key} without location data`, error);
		}
	}

	// One decoded input shared by every size; animated GIFs keep their frames.
	const image = sharp(input, { animated: extension === '.gif' });
	const { width, format } = await image.metadata();

	const results = await Promise.allSettled(
		resolutions
			// Never upscale.
			.filter((resolution) => resolution.width < width)
			.map(async (resolution) => {
				// Output keeps the input format; sharp strips all metadata (EXIF, GPS included) from it.
				const { data, info } = await image
					.clone()
					.resize(resolution.width, resolution.height)
					.jpeg({ force: false, quality: 80, mozjpeg: true })
					.png({ force: false })
					.toBuffer({ resolveWithObject: true });
				await S3.send(
					new PutObjectCommand({
						Bucket,
						Key: `${base}-${info.width}x${info.height}${extension}`,
						Body: data,
						ContentType: `image/${format}`,
					}),
				);
			}),
	);

	console.timeEnd(`Process ${Key}`);

	const failed = results.filter((result) => result.status === 'rejected');
	failed.forEach((result) => console.error(result.reason));
	const gpsFailed = gps.changed && !gpsRemoved;
	return reply(failed.length || gpsFailed ? 500 : 200, {
		key: Key,
		sizes: results.length - failed.length,
		failed: failed.length,
		gpsRemoved,
		gpsFailed,
	});
};
