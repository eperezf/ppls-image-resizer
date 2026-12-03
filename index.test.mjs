import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { handler } from './index.mjs';

// Runs the handler against a fake bucket that holds one image; returns the reply and the written keys.
async function run(input, key, headers) {
	const written = [];
	mock.method(S3Client.prototype, 'send', async (command) => {
		if (command instanceof GetObjectCommand) {
			return { Body: { transformToByteArray: async () => input } };
		}
		written.push(command.input.Key);
		return {};
	});
	const response = await handler({ headers, body: JSON.stringify({ Key: key }) });
	mock.restoreAll();
	// A cropped and a proportional size can share a name (same shape as the original).
	return { status: response.statusCode, written: [...new Set(written)].sort() };
}

const image = (width, height) => sharp({ create: { width, height, channels: 3, background: '#808080' } });
// Each size in the original format and as WebP, plus the full image as WebP.
const named = (...sizes) => [...sizes.flatMap((size) => [`u/a-${size}.jpg`, `u/a-${size}.jpg.webp`]), 'u/a.JPG.webp'].sort();

test('writes every size up to and including the original width', async () => {
	const { status, written } = await run(await image(770, 513).jpeg().toBuffer(), 'u/a.JPG');

	assert.equal(status, 200);
	assert.deepEqual(
		written,
		named('100x100', '370x247', '585x293', '770x513', '293x293', '390x390', '585x585', '370x490', '585x775', '770x1020', '293x195'),
	);
});

test('sizes follow the EXIF rotation', async () => {
	// Stored 400x300, displayed 300x400.
	const input = await image(400, 300).jpeg().withMetadata({ orientation: 6 }).toBuffer();
	const { written } = await run(input, 'u/a.JPG');

	assert.deepEqual(written, named('100x100', '293x293', '293x391'));
});

test('WebP originals get no second copy', async () => {
	const { written } = await run(await image(100, 100).webp().toBuffer(), 'u/a.webp');

	assert.deepEqual(written, ['u/a-100x100.webp']);
});

test('GIF is not resized', async () => {
	assert.deepEqual(await run(Buffer.alloc(0), 'u/a.gif'), { status: 400, written: [] });
});

test('requires the secret once one is set', async (t) => {
	process.env.TRIGGER_SECRET = 'test-secret';
	t.after(() => delete process.env.TRIGGER_SECRET);
	const input = await image(100, 100).jpeg().toBuffer();

	assert.equal((await run(input, 'u/a.jpg')).status, 403);
	assert.equal((await run(input, 'u/a.jpg', { 'x-resizer-secret': 'wrong' })).status, 403);
	assert.equal((await run(input, 'u/a.jpg', { 'x-resizer-secret': 'test-secret' })).status, 200);
});
