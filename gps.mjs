// Removes location data from a JPEG without re-encoding it: the GPS block of the
// EXIF is blanked in place (every other EXIF field, the image data and the file
// size stay the same), and XMP packets that carry GPS tags are dropped.
// Non-JPEG input, or JPEG without location data, comes back unchanged.

// Bytes per value for each TIFF field type (1 BYTE ... 10 SRATIONAL).
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const GPS_IFD_POINTER = 0x8825;
const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');
const XMP_HEADER = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');

/**
 * @param {Buffer} input JPEG bytes.
 * @returns {{ buffer: Buffer, changed: boolean }}
 */
export function stripGps(input) {
	if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
		return { buffer: input, changed: false };
	}

	const out = Buffer.from(input);
	const drop = []; // [start, end) ranges of XMP segments to remove.
	let changed = false;
	let pos = 2;

	// Walk the marker segments up to the start of the image data.
	while (pos + 4 <= out.length && out[pos] === 0xff) {
		const marker = out[pos + 1];
		if (marker === 0xda || marker === 0xd9) {
			break;
		}
		const length = out.readUInt16BE(pos + 2);
		const start = pos + 4;
		const end = pos + 2 + length;
		if (length < 2 || end > out.length) {
			break;
		}

		if (marker === 0xe1) {
			if (out.subarray(start, start + 6).equals(EXIF_HEADER)) {
				changed = blankGpsIfd(out, start + 6, end) || changed;
			} else if (
				out.subarray(start, start + XMP_HEADER.length).equals(XMP_HEADER) &&
				out.subarray(start, end).includes('GPS')
			) {
				drop.push([pos, end]);
			}
		}
		pos = end;
	}

	if (!drop.length) {
		return { buffer: out, changed };
	}

	const parts = [];
	let from = 0;
	for (const [start, end] of drop) {
		parts.push(out.subarray(from, start));
		from = end;
	}
	parts.push(out.subarray(from));
	return { buffer: Buffer.concat(parts), changed: true };
}

// Zeroes the GPS IFD's entries and the values they point to. The pointer in
// IFD0 stays and now leads to an empty IFD, which every reader accepts.
function blankGpsIfd(buf, tiff, end) {
	if (tiff + 8 > end) {
		return false;
	}
	const order = buf.toString('latin1', tiff, tiff + 2);
	if (order !== 'II' && order !== 'MM') {
		return false;
	}
	const le = order === 'II';
	const u16 = (at) => (le ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
	const u32 = (at) => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
	const inside = (at, size) => at >= tiff && at + size <= end;

	const ifd0 = tiff + u32(tiff + 4);
	if (!inside(ifd0, 2)) {
		return false;
	}

	let gps = 0;
	const ifd0Count = u16(ifd0);
	for (let i = 0; i < ifd0Count; i++) {
		const entry = ifd0 + 2 + i * 12;
		if (!inside(entry, 12)) {
			return false;
		}
		if (u16(entry) === GPS_IFD_POINTER) {
			gps = tiff + u32(entry + 8);
			break;
		}
	}
	if (!gps || !inside(gps, 2)) {
		return false;
	}

	const count = u16(gps);
	if (!count || !inside(gps + 2, count * 12)) {
		return false;
	}

	for (let i = 0; i < count; i++) {
		const entry = gps + 2 + i * 12;
		const size = (TYPE_SIZE[u16(entry + 2)] ?? 0) * u32(entry + 4);
		// Values over 4 bytes live elsewhere in the TIFF block; smaller ones sit in the entry itself.
		if (size > 4) {
			const value = tiff + u32(entry + 8);
			if (inside(value, size)) {
				buf.fill(0, value, value + size);
			}
		}
		buf.fill(0, entry, entry + 12);
	}
	// No entries; the next-IFD offset that follows is now zero too, so the chain ends here.
	buf.fill(0, gps, gps + 2);
	return true;
}
