/**
 * Phone cameras make 3–8 MB photos. Before uploading, shrink a large photo
 * to at most `maxSide` pixels on its long side as a JPEG: still sharp enough
 * to read a face, a plate or an ID, but a few hundred KB, so uploads are
 * quick on mobile data and fit the server's limit. Small photos, and any the
 * browser can't decode (it then sends the original), are left as they are.
 */
export async function shrinkPhoto(file, { maxSide = 1800, quality = 0.85, keepUnder = 700 * 1024 } = {}) {
  if (!(file instanceof File) || !file.size || !/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type || 'image/jpeg')) return file
  if (file.size <= keepUnder) return file
  try {
    let bitmap
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      bitmap = await createImageBitmap(file)
    }
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#FFFFFF' // transparent PNGs become white, not black
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    bitmap.close?.()
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob || blob.size >= file.size) return file
    const name = `${(file.name || 'photo').replace(/\.[^.]+$/, '')}.jpg`
    return new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() })
  } catch {
    return file
  }
}

/** Shrink the named photo fields of a FormData in place. */
export async function shrinkFormPhotos(form, names) {
  for (const name of names) {
    const file = form.get(name)
    if (file instanceof File && file.size) form.set(name, await shrinkPhoto(file))
  }
  return form
}
