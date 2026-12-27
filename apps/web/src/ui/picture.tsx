import { getImageProps, type ImageProps } from 'next/image';

/**
 * next/image without its inline style, which the content security policy blocks. What that style did is in the
 * stylesheet.
 */
export function Picture(props: ImageProps) {
  const { style: _inline, ...image } = getImageProps(props).props;
  return <img {...image} fetchPriority={props.priority ? 'high' : undefined} />;
}
