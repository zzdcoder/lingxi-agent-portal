const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DEFAULT_MAX_SIDE = 2048;
const DEFAULT_JPEG_QUALITY = 0.85;

export const IMAGE_ATTACHMENT_ACCEPT = Array.from(IMAGE_MIME_TYPES).join(',');
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_MAX_PER_MESSAGE = 4;

export function isImageFile(file: File): boolean {
  return IMAGE_MIME_TYPES.has(file.type.toLowerCase());
}

/**
 * 在上传前缩小超长图片，减少上传流量与首字延迟。
 * PNG 保持 PNG 以保留透明通道；其余格式重编码为 JPEG。
 */
export async function compressImage(
  file: File,
  maxSide = DEFAULT_MAX_SIDE,
  quality = DEFAULT_JPEG_QUALITY,
): Promise<File> {
  if (!isImageFile(file)) return file;

  const bitmap = await createImageBitmap(file);
  try {
    const longEdge = Math.max(bitmap.width, bitmap.height);
    if (longEdge <= maxSide) return file;

    const scale = maxSide / longEdge;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器不支持图片压缩');
    context.drawImage(bitmap, 0, 0, width, height);

    const outputType = file.type.toLowerCase() === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        result => result ? resolve(result) : reject(new Error('图片压缩失败')),
        outputType,
        quality,
      );
    });
    const extension = outputType === 'image/png' ? 'png' : 'jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${baseName}.${extension}`, {
      type: outputType,
      lastModified: file.lastModified,
    });
  } finally {
    bitmap.close();
  }
}
