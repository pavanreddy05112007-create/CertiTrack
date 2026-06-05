// Manual OCR/QR diagnostic for the certificate verification flow.
const path = require('path');
const Tesseract = require('tesseract.js');
const jsQR = require('jsqr');
const sharp = require('sharp');
const fs = require('fs').promises;
const pdf = require('pdf-parse');

const DEFAULT_SAMPLE = path.resolve(
  __dirname,
  '../../../samples/HCI_result_adityakamath.pdf'
);

const QR_RESIZE_WIDTHS = [900, 1400, 2200, 3200];

const normalizeText = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s/-]/g, '')
    .trim();


const detectQrFromBuffer = async (buffer) => {
  const base = sharp(buffer).ensureAlpha();
  const metadata = await base.metadata();
  if (!metadata.width || !metadata.height) return '';

  const crops = [
    { left: 0, top: 0, width: metadata.width, height: metadata.height },
  ];

  for (const crop of crops) {
    const left = Math.max(0, crop.left);
    const top = Math.max(0, crop.top);
    const width = Math.min(metadata.width - left, crop.width);
    const height = Math.min(metadata.height - top, crop.height);
    if (width <= 0 || height <= 0) continue;

    for (const resizeWidth of QR_RESIZE_WIDTHS) {
      const { data, info } = await base
        .clone()
        .extract({ left, top, width, height })
        .normalise()
        .resize({ width: resizeWidth, withoutEnlargement: false })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      if (info.channels !== 4) continue;

      const qr = jsQR(new Uint8ClampedArray(data), info.width, info.height, {
        inversionAttempts: 'attemptBoth',
      });
      if (qr?.data) return qr.data;
    }
  }

  return '';
};

const main = async () => {
  const samplePath = path.resolve(process.argv[2] || DEFAULT_SAMPLE);
  const buffer = await fs.readFile(samplePath);

  try {
    let text = '';
    let qrCode = '';

    if (samplePath.endsWith('.pdf')) {
        if (pdf.PDFParse) {
            const parser = new pdf.PDFParse(new Uint8Array(buffer));
            const data = await parser.getText();
            text = data.text;
        } else {
            const data = await pdf(buffer);
            text = data.text;
        }
    } else {
      const { data: ocrData } = await Tesseract.recognize(buffer, 'eng');
      text = ocrData.text;
      qrCode = await detectQrFromBuffer(buffer);
    }

    const normalizedOcr = normalizeText(text);
    const expectedPhrases = [
      'nptel',
      'aditya s kamath',
      'human computer interaction',
      'jan-apr 2026',
    ];
    const missingPhrases = expectedPhrases.filter(
      (phrase) => !normalizedOcr.includes(normalizeText(phrase))
    );

    console.log(`Sample: ${samplePath}`);
    console.log(`QR: ${qrCode || 'NOT FOUND (or PDF)'}`);
    console.log('--- EXTRACTED TEXT START ---');
    console.log(text);
    console.log('--- EXTRACTED TEXT END ---');

    if (missingPhrases.length) {
      throw new Error(`Text extraction missed expected phrases: ${missingPhrases.join(', ')}`);
    }

    console.log('PASS: Found the expected certificate text.');
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exit(1);
  }
};

main().catch((error) => {
  console.error(`FAIL: ${error.message}`);
  process.exit(1);
});
