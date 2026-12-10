'use client';
// Images in messages open large here instead of a new tab: the desktop app's webview has no tabs, so
// target=_blank did nothing there. One delegated listener for attachment images and Markdown images.
import { useEffect, useRef, useState } from 'react';
import { useT } from './I18n';
import { Icon } from './ui';

export function Lightbox() {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [img, setImg] = useState<{ src: string; alt: string } | null>(null);
  useEffect(() => {
    const open = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // modifier click still opens a tab in browsers
      const a = (e.target as Element).closest?.('a.att-image, a.md-img');
      const i = a?.querySelector('img');
      if (!a || !i) return;
      e.preventDefault();
      setImg({ src: a.getAttribute('href')!, alt: i.alt });
      ref.current?.showModal();
    };
    document.addEventListener('click', open);
    return () => document.removeEventListener('click', open);
  }, []);
  return (
    <dialog ref={ref} className="lightbox" aria-label={img?.alt} onClose={() => setImg(null)}
      onClick={(e) => { if (e.target === e.currentTarget) ref.current?.close(); }}>
      {img && <>
        <img src={img.src} alt={img.alt} />
        <div className="lightbox-bar">
          <span className="grow ellipsis">{img.alt}</span>
          <a className="icon-btn" href={img.src} download={img.alt} aria-label={t('lightbox.download')}><Icon name="download" /></a>
          <button type="button" className="icon-btn" autoFocus aria-label={t('common.close')} onClick={() => ref.current?.close()}><Icon name="x" /></button>
        </div>
      </>}
    </dialog>
  );
}
