import { useEffect, useState } from 'react';

/** Never flash the previous version while a new preview is loading. */
export function useMediaUrl(blob: Blob | null) {
  const [media, setMedia] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!blob) { setMedia(null); return; }
    const url = URL.createObjectURL(blob);
    setMedia({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return media?.blob === blob ? media.url : '';
}
