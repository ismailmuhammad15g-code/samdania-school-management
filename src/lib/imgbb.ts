const IMGBB_ENDPOINT = 'https://api.imgbb.com/1/upload';
const IMGBB_API_KEY = 'b6e7f704bd9db049251beab63469cebb';

export async function uploadStudentPhoto(file: File): Promise<string> {
  const body = new FormData();
  body.append('key', IMGBB_API_KEY);
  body.append('image', file);

  const response = await fetch(IMGBB_ENDPOINT, { method: 'POST', body });
  const result = await response.json() as { success?: boolean; data?: { display_url?: string; url?: string }; error?: { message?: string } };
  const url = result.data?.display_url || result.data?.url;
  if (!response.ok || !result.success || !url) {
    throw new Error(result.error?.message || 'Photo upload failed.');
  }
  return url;
}

export async function makeSignatureTransparent(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    bitmap.close();
    throw new Error('স্বাক্ষরের transparency তৈরি করা যায়নি।');
  }

  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = image.data;

  for (let index = 0; index < pixels.length; index += 4) {
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    const brightness = (red + green + blue) / 3;
    const isNearWhite = brightness > 238 && Math.max(red, green, blue) - Math.min(red, green, blue) < 18;
    if (isNearWhite) pixels[index + 3] = 0;
  }
  context.putImageData(image, 0, 0);

  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Transparent PNG তৈরি করা যায়নি।')), 'image/png');
  });
  return new File([png], 'teacher-signature.png', { type: 'image/png' });
}
