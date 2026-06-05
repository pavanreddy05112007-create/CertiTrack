// ============================================
// CertiTrack - Certificate Verification Service (Lightweight)
// ============================================
const Tesseract = require('tesseract.js');
const jsQR = require('jsqr');
const sharp = require('sharp');
const fs = require('fs').promises;
const { fileURLToPath } = require('url');
const pdf = require('pdf-parse');
const { ApiError } = require('../middleware/errorHandler');

const QR_RESIZE_WIDTHS = [900, 1400, 2200, 3200];

const FIELD_ALIASES = {
  studentName: ['student name', 'name'],
  certificateName: ['certificate name', 'course', 'title'],
  issuedBy: ['issued by', 'issuer', 'organization', 'institution'],
  issueDate: ['issue date', 'date'],
};

const FIELD_LABELS = {
  studentName: 'Student Name',
  certificateName: 'Certificate Name',
  issuedBy: 'Issued By',
  issueDate: 'Issue Date',
};

const normalizeText = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\w\s/-]/g, '')
    .trim();

const normalizeDate = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
};

const isPdfSource = (url, fileType = '', contentType = '') => {
  if (fileType === 'pdf') return true;
  if (contentType.toLowerCase().includes('pdf')) return true;

  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return String(url || '').toLowerCase().split(/[?#]/)[0].endsWith('.pdf');
  }
};

const fetchFileBuffer = async (url) => {
  if (String(url).startsWith('file://')) {
    const path = fileURLToPath(url);
    const buffer = await fs.readFile(path);
    return {
      buffer,
      contentType: isPdfSource(url) ? 'application/pdf' : '',
      finalUrl: url,
    };
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
  }
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get('content-type') || '',
    finalUrl: response.url || url,
  };
};

const extractTextFromPdf = async (buffer) => {
  try {
    // pdf-parse might export a function directly or an object with the function
    const parse = typeof pdf === 'function' ? pdf : pdf.default || (pdf.PDFParse && typeof pdf.PDFParse === 'function' ? (b) => new pdf.PDFParse(b).getText() : null);

    if (!parse) {
        // Handle the specific object structure we saw in node -e
        if (pdf.PDFParse) {
            const parser = new pdf.PDFParse(new Uint8Array(buffer));
            const data = await parser.getText();
            return normalizeText(data.text);
        }
        throw new Error('pdf-parse is not a function and PDFParse is not available');
    }

    const data = await parse(buffer);
    return normalizeText(data.text || data);
  } catch (error) {
    console.error('PDF Extraction Error:', error);
    return '';
  }
};

const detectQrFromBuffer = async (buffer) => {
  try {
    const base = sharp(buffer).ensureAlpha();
    const metadata = await base.metadata();
    if (!metadata.width || !metadata.height) return '';

    // Simplified QR detection - check full image and some common areas
    const crops = [
      { left: 0, top: 0, width: metadata.width, height: metadata.height },
      { left: 0, top: Math.round(metadata.height * 0.5), width: metadata.width, height: Math.round(metadata.height * 0.5) },
      { left: Math.round(metadata.width * 0.5), top: Math.round(metadata.height * 0.5), width: Math.round(metadata.width * 0.5), height: Math.round(metadata.height * 0.5) },
    ];

    for (const crop of crops) {
      for (const resizeWidth of QR_RESIZE_WIDTHS) {
        const { data, info } = await base
          .clone()
          .extract(crop)
          .resize({ width: resizeWidth, withoutEnlargement: false })
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });

        const qr = jsQR(new Uint8ClampedArray(data), info.width, info.height);
        if (qr?.data) return qr.data;
      }
    }
  } catch (error) {
    console.error('QR Detection Error:', error);
  }
  return '';
};

const ocrBuffer = async (buffer) => {
  const { data } = await Tesseract.recognize(buffer, 'eng');
  return normalizeText(data.text);
};

const fieldConfidence = (text, value, aliases = []) => {
  const normalizedValue = normalizeText(value);
  if (!normalizedValue) return 0;

  if (text.includes(normalizedValue)) return 1;

  const words = normalizedValue.split(' ').filter(Boolean);
  if (!words.length) return 0;
  const hitCount = words.filter((word) => text.includes(word)).length;
  const wordScore = hitCount / words.length;

  if (wordScore >= 0.75) return wordScore;
  if (aliases.some((alias) => text.includes(normalizeText(alias))) && wordScore >= 0.5) {
    return Math.max(wordScore, 0.65);
  }

  return wordScore;
};

const dateConfidence = (text, value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 0;

  const year = String(date.getFullYear());
  const dateVariants = [
    normalizeDate(date),
    date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: '2-digit' }),
    date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: '2-digit' }),
  ].map(normalizeText);

  if (dateVariants.some((variant) => variant && text.includes(variant))) return 1;
  if (text.includes(year)) return 0.5;

  return 0;
};

const extractCertificateProof = async (certificate) => {
  try {
    const { buffer, contentType } = await fetchFileBuffer(certificate.fileUrl);
    let certificateText = '';

    if (contentType.includes('pdf')) {
      certificateText = await extractTextFromPdf(buffer);
    } else {
      certificateText = await ocrBuffer(buffer);
    }

    let proofUrl = certificate.proofOfCertificateLink;
    if (certificate.proofOfCertificateType === 'qr_attached') {
      if (!contentType.includes('pdf')) {
        const qrCode = await detectQrFromBuffer(buffer);
        if (qrCode) proofUrl = qrCode;
      }
    }

    const fields = {
      studentName: certificate.studentName,
      certificateName: certificate.certificateName,
      issuedBy: certificate.issuedBy,
      issueDate: certificate.issueDate,
    };

    const matchedFields = [];
    const mismatchedFields = [];
    let scoreTotal = 0;

    Object.entries(fields).forEach(([field, expectedValue]) => {
      const aliases = FIELD_ALIASES[field] || [];
      const fieldLabel = FIELD_LABELS[field] || field;
      let fieldScore = 0;

      if (field === 'issueDate') {
        fieldScore = dateConfidence(certificateText, expectedValue);
      } else {
        fieldScore = fieldConfidence(certificateText, expectedValue, aliases);
      }

      const passed = fieldScore >= 0.65;
      scoreTotal += fieldScore;
      if (passed) matchedFields.push(fieldLabel);
      else mismatchedFields.push(fieldLabel);
    });

    const score = Math.round((scoreTotal / Object.keys(fields).length) * 100);

    let status = 'inconclusive';
    if (mismatchedFields.length === 0) status = 'verified';
    else if (score >= 70) status = 'mismatch';

    return {
      status,
      summary: status === 'verified' ? 'Certificate content matches provided details.' : 'Partial match or inconclusive.',
      notes: proofUrl ? `Proof link: ${proofUrl}. Manual verification of the link is recommended.` : 'No proof link verified.',
      score,
      matchedFields,
      mismatchedFields,
    };
  } catch (error) {
    console.error('Verification Error:', error);
    return {
      status: 'inconclusive',
      summary: 'Verification failed due to an error.',
      notes: error.message,
      score: 0,
      matchedFields: [],
      mismatchedFields: ['all'],
    };
  }
};

module.exports = {
  extractCertificateProof,
};
