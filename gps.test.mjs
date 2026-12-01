import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { stripGps } from './gps.mjs';

const pixels = { create: { width: 64, height: 48, channels: 3, background: '#808080' } };
const gpsExif = {
	IFD0: { Make: 'TestCam', Model: 'Model X' },
	IFD3: {
		GPSLatitudeRef: 'S',
		GPSLatitude: '33/1 26/1 1234/100',
		GPSLongitudeRef: 'W',
		GPSLongitude: '70/1 38/1 5678/100',
	},
};

// Reads the GPS IFD entry count back, the same way a viewer would find it.
async function gpsEntryCount(jpeg) {
	const { exif } = await sharp(jpeg).metadata();
	const tiff = 6;
	const le = exif.toString('latin1', tiff, tiff + 2) === 'II';
	const u16 = (at) => (le ? exif.readUInt16LE(at) : exif.readUInt16BE(at));
	const u32 = (at) => (le ? exif.readUInt32LE(at) : exif.readUInt32BE(at));
	const ifd0 = tiff + u32(tiff + 4);
	for (let i = 0; i < u16(ifd0); i++) {
		const entry = ifd0 + 2 + i * 12;
		if (u16(entry) === 0x8825) {
			return u16(tiff + u32(entry + 8));
		}
	}
	return null;
}

test('blanks GPS in EXIF, keeps the rest and the image', async () => {
	const input = await sharp(pixels).jpeg().withExif(gpsExif).toBuffer();
	assert.ok((await gpsEntryCount(input)) > 0, 'fixture has GPS');

	const { buffer, changed } = stripGps(input);

	assert.equal(changed, true);
	assert.equal(await gpsEntryCount(buffer), 0);
	assert.equal(buffer.length, input.length, 'no re-encode, same size');
	assert.ok(buffer.includes('TestCam'), 'other EXIF kept');
	const { width, height } = await sharp(buffer).metadata();
	assert.deepEqual([width, height], [64, 48]);
	// Image data untouched: decoded pixels are identical.
	assert.ok((await sharp(input).raw().toBuffer()).equals(await sharp(buffer).raw().toBuffer()));
});

test('drops XMP packets that hold GPS', async () => {
	const xmp =
		'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
		'<rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="33,26.2S"/></rdf:RDF></x:xmpmeta>';
	const input = await sharp(pixels).jpeg().withXmp(xmp).toBuffer();
	assert.ok(input.includes('GPSLatitude'), 'fixture has XMP GPS');

	const { buffer, changed } = stripGps(input);

	assert.equal(changed, true);
	assert.ok(!buffer.includes('GPSLatitude'));
	assert.equal((await sharp(buffer).metadata()).width, 64);
});

test('leaves JPEGs without location and other formats alone', async () => {
	const plain = await sharp(pixels).jpeg().withExif({ IFD0: { Make: 'TestCam' } }).toBuffer();
	assert.equal(stripGps(plain).changed, false);
	assert.ok(stripGps(plain).buffer.equals(plain));

	const png = await sharp(pixels).png().toBuffer();
	assert.equal(stripGps(png).changed, false);
	assert.equal(stripGps(png).buffer, png);
});
