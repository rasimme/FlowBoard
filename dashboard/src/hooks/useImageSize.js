import { useEffect, useState } from 'react';

/** How large an image is, `{ width, height }`, once that is known: before it is shown, and also if it is not. */
export function useImageSize(src) {
  const [found, setFound] = useState(null);
  useEffect(() => {
    if (!src) return undefined;
    const image = new Image();
    image.onload = () => setFound({ src, size: { width: image.naturalWidth, height: image.naturalHeight } });
    image.src = src;
    return () => { image.onload = null; };
  }, [src]);
  return src && found?.src === src ? found.size : null;
}
