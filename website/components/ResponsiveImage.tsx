import { getImageProps, type ImageProps } from "next/image";

/** Keep Next's responsive optimizer without its default inline color style. */
export default function ResponsiveImage(input: ImageProps) {
  const { props } = getImageProps(input);
  const { style: _style, alt, ...attributes } = props;
  return <img alt={alt} {...attributes} />;
}
