/**
 * PDF & Document Text Extractor
 * Supports PDF, DOC/DOCX, and plain text files
 */
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const fs = require('fs');
const path = require('path');

/**
 * Extract text content from an uploaded file
 * @param {string} filePath  - Absolute path to the file
 * @param {string} mimeType  - MIME type of the file
 * @returns {Promise<string>} Extracted plain text
 */
async function extractText(filePath, mimeType) {
  const ext = path.extname(filePath).toLowerCase();

  try {
    if (mimeType === 'application/pdf' || ext === '.pdf') {
      return await extractFromPDF(filePath);
    }

    if (
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      ext === '.docx'
    ) {
      return await extractFromDOCX(filePath);
    }

    if (mimeType === 'application/msword' || ext === '.doc') {
      // Fallback for old .doc files — treat as binary and try mammoth
      return await extractFromDOCX(filePath);
    }

    if (mimeType === 'text/plain' || ext === '.txt') {
      return fs.readFileSync(filePath, 'utf-8');
    }

    throw new Error(`Unsupported file type: ${mimeType || ext}`);
  } catch (err) {
    console.error('Text extraction error:', err.message);
    throw new Error(`Failed to extract text from file: ${err.message}`);
  }
}

async function extractFromPDF(filePath) {
  const dataBuffer = fs.readFileSync(filePath);
  const data = await pdfParse(dataBuffer, {
    // Normalize whitespace
    normalizeWhitespace: true,
  });

  if (!data.text || data.text.trim().length < 50) {
    throw new Error('PDF appears to be image-based or empty (OCR not supported)');
  }

  return cleanText(data.text);
}

async function extractFromDOCX(filePath) {
  const result = await mammoth.extractRawText({ path: filePath });

  if (result.messages && result.messages.length > 0) {
    console.warn('DOCX extraction warnings:', result.messages.map(m => m.message).join('; '));
  }

  if (!result.value || result.value.trim().length < 50) {
    throw new Error('DOCX file appears to be empty');
  }

  return cleanText(result.value);
}

/**
 * Clean and normalize extracted text
 */
function cleanText(text) {
  return text
    // Remove excessive whitespace/newlines
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    // Remove common PDF artifacts
    .replace(/[^\x20-\x7E\n]/g, ' ')
    .replace(/\s+/g, ' ')
    // Restore meaningful line breaks
    .replace(/ \n /g, '\n')
    .trim();
}

/**
 * Get file size in MB
 */
function getFileSizeMB(filePath) {
  const stats = fs.statSync(filePath);
  return (stats.size / (1024 * 1024)).toFixed(2);
}

module.exports = { extractText, cleanText, getFileSizeMB };
