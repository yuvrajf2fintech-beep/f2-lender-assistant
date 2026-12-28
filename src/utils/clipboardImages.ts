/** Extract image files (e.g. screenshots pasted with Ctrl+V) from ClipboardData. */
export function extractClipboardImages(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  const extracted: File[] = [];
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
  let seq = 1;

  const normalizeImageFile = (raw: File): File => {
    const mime = (raw.type || 'image/png').toLowerCase();
    const ext = mime.includes('jpeg') || mime.includes('jpg')
      ? 'jpg'
      : mime.includes('webp')
      ? 'webp'
      : 'png';
    const rawName = (raw.name || '').trim();
    const isGeneric = !rawName || /^image\.(png|jpe?g|webp)$/i.test(rawName);
    const finalName = isGeneric ? `screenshot_${stamp}_${seq++}.${ext}` : rawName;
    return new File([raw], finalName, { type: raw.type || `image/${ext}` });
  };

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) extracted.push(normalizeImageFile(f));
      }
    }
  }

  if (extracted.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (const f of Array.from(clipboardData.files)) {
      if (f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name)) {
        extracted.push(normalizeImageFile(f));
      }
    }
  }

  return extracted;
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name);
}
