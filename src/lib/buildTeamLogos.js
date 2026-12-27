export const LOGO_BUCKET = 'build-team-logos'
export const MAX_LOGO_BYTES = 200 * 1024
export const MAX_LOGO_INPUT_BYTES = 5 * 1024 * 1024
const INPUT_TYPES = ['image/png', 'image/jpeg', 'image/webp']

export async function compressBuildTeamLogo(file, { decode = globalThis.createImageBitmap, makeCanvas = () => document.createElement('canvas') } = {}) {
  if (!file || !INPUT_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.')
  if (!file.size || file.size > MAX_LOGO_INPUT_BYTES) throw new Error('Choose an image smaller than 5 MB.')
  let bitmap
  try {
    bitmap = await decode(file)
    if (!bitmap.width || !bitmap.height) throw new Error('The image has no valid dimensions.')
    const canvas = makeCanvas()
    for (const edge of [256, 192, 128]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Image processing is unavailable in this browser.')
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not compress this image.')), 'image/webp', 0.85))
      if (INPUT_TYPES.includes(blob.type) && blob.size <= MAX_LOGO_BYTES) return blob
    }
    throw new Error('This image is too large after compression. Please choose a simpler logo.')
  } finally { bitmap?.close?.() }
}

export function logoObjectPath(client, url, labId) {
  if (!url) return null
  const { data } = client.storage.from(LOGO_BUCKET).getPublicUrl('')
  const prefix = `${data.publicUrl.replace(/\/$/, '')}/${labId}/`
  if (!url.startsWith(prefix)) return null
  const filename = url.slice(prefix.length)
  return /^[0-9a-f-]+\.(webp|png|jpg)$/i.test(filename) ? `${labId}/${filename}` : null
}

export async function saveBuildTeamLogo(client, labId, blob, { previousUrl = null, objectId = crypto.randomUUID() } = {}) {
  if (!['image/webp', 'image/png', 'image/jpeg'].includes(blob.type) || !blob.size || blob.size > MAX_LOGO_BYTES) throw new Error('Logo must be a compressed image under 200 KB.')
  const extension = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png'
  const path = `${labId}/${objectId}.${extension}`
  const bucket = client.storage.from(LOGO_BUCKET)
  const { error: uploadError } = await bucket.upload(path, blob, { contentType: blob.type, cacheControl: '31536000', upsert: false })
  if (uploadError) throw uploadError
  const { data } = bucket.getPublicUrl(path)
  const { data: saved, error } = await client.from('labs').update({ logo_url: data.publicUrl }).eq('id', labId).select('id').single()
  if (error || !saved) {
    // Only remove the new file if the database confirms it was not saved.
    const current = await client.from('labs').select('logo_url').eq('id', labId).single()
    if (!current.error && current.data?.logo_url === data.publicUrl) return { url: data.publicUrl, cleanupFailed: false }
    if (!current.error) await bucket.remove([path])
    throw error || new Error('The logo was not saved. Please try again.')
  }
  const previousPath = logoObjectPath(client, previousUrl, labId)
  if (previousPath && previousPath !== path) {
    const { error: cleanupError } = await bucket.remove([previousPath])
    return { url: data.publicUrl, cleanupFailed: Boolean(cleanupError) }
  }
  return { url: data.publicUrl, cleanupFailed: false }
}
