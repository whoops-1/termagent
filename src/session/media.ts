import type { ChatDocumentAttachment, ChatImageAttachment, ChatMediaAttachments } from '../protocol/api.js'

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const DOCUMENT_TYPES = new Set([
  'application/pdf',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/html',
  'text/plain',
  'text/markdown',
])
const MAX_IMAGE_BYTES = 3_750_000
const MAX_DOCUMENT_BYTES = 4_500_000
const MAX_PROMPT_MEDIA_BYTES = 8 * 1024 * 1024
const MAX_PROMPT_IMAGES = 20
const MAX_PROMPT_DOCUMENTS = 5

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function filename(value: unknown, required: boolean): string | undefined {
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Attachment filename must be a non-empty string of at most 200 safe characters.')
  }
  const cleaned = value.replace(/[\\/]/g, '_').replace(/\.\./g, '_').trim().slice(0, 200)
  if (!cleaned) throw new Error('Attachment filename is invalid.')
  return cleaned
}

function imageDimensions(mediaType: string, bytes: Uint8Array): { width: number; height: number } | undefined {
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))
  if (mediaType === 'image/png' && bytes.length >= 24 && ascii(0, 8) === '\x89PNG\r\n\x1a\n') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
  }
  if (mediaType === 'image/gif' && bytes.length >= 10 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
  }
  if (mediaType === 'image/webp' && bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const chunk = ascii(12, 4)
    if (chunk === 'VP8X') {
      const width = 1 + bytes[24]! + (bytes[25]! << 8) + (bytes[26]! << 16)
      const height = 1 + bytes[27]! + (bytes[28]! << 8) + (bytes[29]! << 16)
      return { width, height }
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const width = 1 + ((bytes[22]! & 0x3f) << 8) + bytes[21]!
      const height = 1 + ((bytes[24]! & 0x0f) << 10) + (bytes[23]! << 2) + ((bytes[22]! & 0xc0) >> 6)
      return { width, height }
    }
  }
  if (mediaType === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue }
      while (bytes[offset] === 0xff) offset++
      const marker = bytes[offset++]!
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > bytes.length) break
      const segmentLength = view.getUint16(offset, false)
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break
      if (frameMarkers.has(marker) && segmentLength >= 7) {
        return { height: view.getUint16(offset + 3, false), width: view.getUint16(offset + 5, false) }
      }
      offset += segmentLength
    }
  }
  return undefined
}

function decodeBase64(value: unknown, maxBytes: number, label: string): { data: string; bytes: number } {
  if (typeof value !== 'string' || value.length === 0 || value.length > Math.ceil(maxBytes * 4 / 3) + 8 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`${label} data must be valid base64 and no larger than ${(maxBytes / 1_000_000).toFixed(2)} MB.`)
  }
  const buffer = Buffer.from(value, 'base64')
  if (!buffer.length || buffer.length > maxBytes || buffer.toString('base64') !== value) {
    throw new Error(`${label} data must be canonical base64 and no larger than ${(maxBytes / 1_000_000).toFixed(2)} MB.`)
  }
  return { data: value, bytes: buffer.byteLength }
}

/** Validate and bound media before it becomes durable session history. */
export function normalizeChatMediaAttachments(value: unknown): ChatMediaAttachments {
  if (value === undefined || value === null) return {}
  if (!isRecord(value)) throw new Error('Prompt attachments must be an object.')
  const rawImages = value.images === undefined ? [] : value.images
  const rawDocuments = value.documents === undefined ? [] : value.documents
  if (!Array.isArray(rawImages) || !Array.isArray(rawDocuments)) throw new Error('Prompt images and documents must be arrays.')
  if (rawImages.length > MAX_PROMPT_IMAGES) throw new Error('A prompt can contain at most 20 images.')
  if (rawDocuments.length > MAX_PROMPT_DOCUMENTS) throw new Error('A prompt can contain at most five documents.')

  let totalBytes = 0
  const images: ChatImageAttachment[] = rawImages.map((item, index) => {
    if (!isRecord(item)) throw new Error(`Image attachment ${index + 1} is invalid.`)
    if (typeof item.mediaType !== 'string' || !IMAGE_TYPES.has(item.mediaType.toLowerCase())) {
      throw new Error(`Image attachment ${index + 1} has an unsupported media type.`)
    }
    const encoded = decodeBase64(item.data, MAX_IMAGE_BYTES, 'Image attachment')
    const dimensions = imageDimensions(item.mediaType.toLowerCase(), Buffer.from(encoded.data, 'base64'))
    if (dimensions && (dimensions.width > 8_000 || dimensions.height > 8_000)) {
      throw new Error(`Image attachment ${index + 1} must not exceed 8,000 pixels in either dimension.`)
    }
    totalBytes += encoded.bytes
    const safeName = filename(item.filename, false)
    return {
      mediaType: item.mediaType.toLowerCase() as ChatImageAttachment['mediaType'],
      data: encoded.data,
      ...(safeName ? { filename: safeName } : {}),
    }
  })
  const documents: ChatDocumentAttachment[] = rawDocuments.map((item, index) => {
    if (!isRecord(item)) throw new Error(`Document attachment ${index + 1} is invalid.`)
    if (typeof item.mediaType !== 'string' || !DOCUMENT_TYPES.has(item.mediaType.toLowerCase())) {
      throw new Error(`Document attachment ${index + 1} has an unsupported media type.`)
    }
    const encoded = decodeBase64(item.data, MAX_DOCUMENT_BYTES, 'Document attachment')
    totalBytes += encoded.bytes
    return {
      mediaType: item.mediaType.toLowerCase() as ChatDocumentAttachment['mediaType'],
      data: encoded.data,
      filename: filename(item.filename, true)!,
    }
  })
  if (totalBytes > MAX_PROMPT_MEDIA_BYTES) throw new Error('Combined prompt attachments cannot exceed 8 MiB.')
  return {
    ...(images.length ? { images } : {}),
    ...(documents.length ? { documents } : {}),
  }
}

export function chatMediaByteLength(message: { images?: ChatImageAttachment[]; documents?: ChatDocumentAttachment[] }): number {
  let total = 0
  for (const item of [...(message.images || []), ...(message.documents || [])]) {
    if (typeof item.data === 'string') total += Math.floor(item.data.length * 3 / 4)
  }
  return total
}