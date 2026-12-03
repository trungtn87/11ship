export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const IMAGE_LIMIT = 2_097_152;
export const IMAGE_HINT = 'Chọn ảnh JPEG, PNG hoặc WebP, tối đa 2 MB.';

export async function imageBody(file: Blob) {
  if (!IMAGE_TYPES.includes(file.type) || file.size < 1 || file.size > IMAGE_LIMIT) throw new Error(IMAGE_HINT);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const starts = (signature: number[], offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);
  const matches = {
    'image/jpeg': starts([0xff, 0xd8, 0xff]),
    'image/png': starts([137, 80, 78, 71, 13, 10, 26, 10]),
    'image/webp': starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8),
  };
  if (!matches[file.type as keyof typeof matches]) throw new Error(IMAGE_HINT);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { content_type: file.type, data_base64: btoa(binary) };
}
