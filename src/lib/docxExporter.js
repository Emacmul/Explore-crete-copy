/**
 * Creates a .docx file in the browser (no external dependencies).
 * The .docx is a ZIP archive containing XML files.
 * Break tags (<break .../>) are stored as escaped text so they survive
 * a round-trip through fileTextExtractor.js.
 */

// CRC32 lookup table
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Build a minimal ZIP archive (stored, no compression).
 * @param {Array<{name: string, content: string|Uint8Array}>} files  `content` may be
 *   a plain string (encoded as UTF-8, e.g. an XML part of a .docx) or a Uint8Array
 *   (used as-is, e.g. an already-binary audio file) — this dual support is what lets
 *   src/lib/tourBackupZip.js nest binary audio and text-built .docx files side by
 *   side in one outer ZIP, reusing this exact same writer for both.
 * @param {string} [mimeType] — defaults to the .docx MIME type for backward
 *   compatibility with the original single-purpose caller below.
 * @returns {Blob}
 */
export function createZip(files, mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
  const encoder = new TextEncoder();

  const entries = files.map((f) => {
    const nameBytes = encoder.encode(f.name);
    const contentBytes = typeof f.content === 'string' ? encoder.encode(f.content) : f.content;
    return { name: f.name, nameBytes, contentBytes, crc: crc32(contentBytes) };
  });

  // Compute local-header sizes and offsets
  let offset = 0;
  for (const e of entries) {
    e.dataOffset = offset;
    offset += 30 + e.nameBytes.length + e.contentBytes.length;
  }
  const centralDirOffset = offset;

  // Central directory size
  let centralDirSize = 0;
  for (const e of entries) {
    centralDirSize += 46 + e.nameBytes.length;
  }

  const totalSize = centralDirOffset + centralDirSize + 22;
  const buf = new Uint8Array(totalSize);
  const view = new DataView(buf.buffer);
  let pos = 0;

  // Local file headers + data
  for (const e of entries) {
    view.setUint32(pos, 0x04034b50, true); pos += 4;   // signature
    view.setUint16(pos, 20, true); pos += 2;            // version needed
    view.setUint16(pos, 0, true); pos += 2;             // flags
    view.setUint16(pos, 0, true); pos += 2;             // compression: stored
    view.setUint16(pos, 0, true); pos += 2;             // mod time
    view.setUint16(pos, 0, true); pos += 2;             // mod date
    view.setUint32(pos, e.crc, true); pos += 4;
    view.setUint32(pos, e.contentBytes.length, true); pos += 4; // compressed size
    view.setUint32(pos, e.contentBytes.length, true); pos += 4; // uncompressed size
    view.setUint16(pos, e.nameBytes.length, true); pos += 2;
    view.setUint16(pos, 0, true); pos += 2;             // extra field length
    buf.set(e.nameBytes, pos); pos += e.nameBytes.length;
    buf.set(e.contentBytes, pos); pos += e.contentBytes.length;
  }

  // Central directory
  for (const e of entries) {
    view.setUint32(pos, 0x02014b50, true); pos += 4;   // signature
    view.setUint16(pos, 20, true); pos += 2;            // version made by
    view.setUint16(pos, 20, true); pos += 2;            // version needed
    view.setUint16(pos, 0, true); pos += 2;             // flags
    view.setUint16(pos, 0, true); pos += 2;             // compression
    view.setUint16(pos, 0, true); pos += 2;             // mod time
    view.setUint16(pos, 0, true); pos += 2;             // mod date
    view.setUint32(pos, e.crc, true); pos += 4;
    view.setUint32(pos, e.contentBytes.length, true); pos += 4;
    view.setUint32(pos, e.contentBytes.length, true); pos += 4;
    view.setUint16(pos, e.nameBytes.length, true); pos += 2;
    view.setUint16(pos, 0, true); pos += 2;             // extra field length
    view.setUint16(pos, 0, true); pos += 2;             // comment length
    view.setUint16(pos, 0, true); pos += 2;             // disk number
    view.setUint16(pos, 0, true); pos += 2;             // internal attrs
    view.setUint32(pos, 0, true); pos += 4;             // external attrs
    view.setUint32(pos, e.dataOffset, true); pos += 4;  // local header offset
    buf.set(e.nameBytes, pos); pos += e.nameBytes.length;
  }

  // End of central directory
  view.setUint32(pos, 0x06054b50, true); pos += 4;
  view.setUint16(pos, 0, true); pos += 2;
  view.setUint16(pos, 0, true); pos += 2;
  view.setUint16(pos, entries.length, true); pos += 2;
  view.setUint16(pos, entries.length, true); pos += 2;
  view.setUint32(pos, centralDirSize, true); pos += 4;
  view.setUint32(pos, centralDirOffset, true); pos += 4;
  view.setUint16(pos, 0, true); pos += 2;

  return new Blob([buf], { type: mimeType });
}

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Build a narration script as a .docx Blob, preserving <break> tags as text.
 * Split out from downloadScriptAsDocx() so src/lib/tourBackupZip.js can build a
 * .docx for every waypoint/segment and nest each one inside one outer backup ZIP,
 * without triggering N separate individual downloads along the way.
 * @param {string} script  The full script text (may contain <break .../> tags)
 * @returns {Blob}
 */
export function buildScriptDocxBlob(script) {
  const escaped = escapeXml(script || '');

  // Each line becomes a <w:p> paragraph; xml:space="preserve" keeps whitespace.
  const paragraphs = escaped
    .split('\n')
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${line}</w:t></w:r></w:p>`)
    .join('');

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:body>' + paragraphs + '</w:body>'
    + '</w:document>';

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '</Types>';

  const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  return createZip([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

/**
 * Build a .docx Blob from an ARRAY of plain lines, one Word paragraph per line.
 * Used by the tour text export (src/lib/tourTextExport.js): unlike buildScriptDocxBlob
 * above, a caller can pass empty lines, which become empty paragraphs — the exported
 * layout relies on them (a blank line between the heading and the description, and one
 * line per photo caption even when that caption is empty).
 * @param {string[]} lines
 * @returns {Blob}
 */
export function buildLinesDocxBlob(lines) {
  const paragraphs = (lines || [])
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line == null ? '' : String(line))}</w:t></w:r></w:p>`)
    .join('');

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:body>' + paragraphs + '</w:body>'
    + '</w:document>';

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '</Types>';

  const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  return createZip([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

/**
 * Export a narration script as a .docx file, preserving <break> tags as text.
 * @param {string} script  The full script text (may contain <break .../> tags)
 * @param {string} filename  Download filename
 */
export function downloadScriptAsDocx(script, filename = 'narration_script.docx') {
  const blob = buildScriptDocxBlob(script);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}