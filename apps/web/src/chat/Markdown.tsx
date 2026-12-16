import { useMemo, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Raw HTML in the text is never rendered (react-markdown escapes it); links open outside.
export interface MarkdownProps {
  text: string;
  /** A link that stays in the app (a file of the project): its hash. Null: it opens outside. */
  linkTo?: (href: string) => string | null;
  /** How to show an image of the project. Null: as any other image. */
  image?: (src: string, alt: string) => ReactNode;
}

export function Markdown({ text, linkTo, image }: MarkdownProps) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const inside = href === undefined ? null : linkTo?.(href);
        if (inside) return <a href={inside}>{children}</a>;
        return (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        );
      },
      img: ({ src, alt = '' }) =>
        (typeof src === 'string' && image?.(src, alt)) || <img src={src} alt={alt} />,
    }),
    [linkTo, image],
  );
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
