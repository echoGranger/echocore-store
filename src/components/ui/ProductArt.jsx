import { useState } from 'react';

/**
 * A product picture, or — when the product has none or it fails to load — a card
 * drawn in the store's theme with the product's name, so no tile is ever blank.
 *
 * variant: 'tile' (name + mark), 'thumb' (initial only), 'backdrop' (pattern only,
 * for heroes that already print the title).
 */
export default function ProductArt({
  src,
  name = '',
  variant = 'tile',
  className = '',
  imgClassName = '',
  alt = '',
  ...imgProps
}) {
  const [failedSrc, setFailedSrc] = useState(null);

  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt={alt}
        className={imgClassName || className}
        onError={() => setFailedSrc(src)}
        {...imgProps}
      />
    );
  }

  const label = String(name || '').trim();
  const initial = Array.from(label)[0] || '';
  return (
    <span className={`product-art product-art--${variant} ${className}`.trim()} aria-hidden="true">
      {variant !== 'backdrop' && <span className="product-art__initial">{initial}</span>}
      {variant === 'tile' && (
        <>
          <span className="product-art__name"><bdi>{label}</bdi></span>
          <span className="product-art__mark">ECHOCORE</span>
        </>
      )}
    </span>
  );
}
