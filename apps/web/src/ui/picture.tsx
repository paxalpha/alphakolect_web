import { getImageProps, type ImageProps } from 'next/image';

/**
 * next/image without its inline style, which the content security policy blocks. That style only hid the alternative
 * words while a picture loads, and every picture here is decoration with none.
 */
export function Picture(props: ImageProps) {
  const { style: _inline, ...image } = getImageProps(props).props;
  return <img {...image} fetchPriority={props.priority ? 'high' : undefined} />;
}
