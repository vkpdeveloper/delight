import {
  type CSSProperties,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

/**
 * The preview document's policy: nothing loads from the network and no
 * script of its own runs. Styles are written by the editor, images come only
 * from the editor's own origin, and fonts from the origin or inline data.
 */
export const FRAME_POLICY =
  "default-src 'none'; img-src 'self' blob: data:; font-src 'self' data:; style-src 'unsafe-inline'; media-src 'self' blob:";

/**
 * The style elements of a preview document, in cascade order: the compiled
 * Tailwind classes, then the project tokens, then the editor's selection
 * outline (edit mode only).
 */
export const FRAME_STYLES = ["tailwind", "tokens", "chrome"] as const;
export type FrameStyle = (typeof FRAME_STYLES)[number];

/** The style element of one kind in a preview document. */
export function frameStyle(doc: Document, kind: FrameStyle): HTMLStyleElement {
  const existing = doc.head.querySelector<HTMLStyleElement>(
    `style[data-delight="${kind}"]`,
  );
  if (existing) return existing;
  const style = doc.createElement("style");
  style.setAttribute("data-delight", kind);
  doc.head.append(style);
  return style;
}

/** Gives a fresh preview document its policy, viewport and style slots. */
export function prepareFrameDocument(doc: Document): void {
  if (doc.head.querySelector('meta[data-delight="policy"]')) return;
  doc.documentElement.lang = "en";
  const policy = doc.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", FRAME_POLICY);
  policy.setAttribute("data-delight", "policy");
  const viewport = doc.createElement("meta");
  viewport.setAttribute("name", "viewport");
  viewport.setAttribute("content", "width=device-width, initial-scale=1");
  doc.head.append(policy, viewport);
  for (const kind of FRAME_STYLES) frameStyle(doc, kind);
}

export interface PreviewFrameProps {
  /** The frame's accessible name. */
  title: string;
  /** CSS pixels: the width the design is laid out at. */
  width: number;
  height: number;
  /** Whether keyboard focus may move into the frame. */
  focusable: boolean;
  className?: string;
  style?: CSSProperties;
  /** Renders into the frame's document once it is ready. */
  children: (doc: Document) => ReactNode;
}

/**
 * A sandboxed frame the artboard renders into. The frame is its own document,
 * so the project's styles and tokens never meet the editor's, its media
 * queries answer to the preview width, and scrolling or focusing inside it
 * never moves the editor's camera.
 *
 * The editor renders into the frame through a React portal: the frame holds
 * no script of its own. `allow-same-origin` lets the editor reach the frame's
 * document and `allow-scripts` lets the editor's event listeners run there in
 * every browser; forms, popups and top-level navigation stay blocked.
 */
export function PreviewFrame({
  title,
  width,
  height,
  focusable,
  className,
  style,
  children,
}: PreviewFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<Document | null>(null);

  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const adopt = () => {
      const next = frame.contentDocument;
      if (!next?.head || !next.body) return;
      prepareFrameDocument(next);
      setDoc((current) => (current === next ? current : next));
    };
    adopt();
    frame.addEventListener("load", adopt);
    return () => frame.removeEventListener("load", adopt);
  }, []);

  return (
    <>
      <iframe
        ref={ref}
        title={title}
        sandbox="allow-same-origin allow-scripts"
        tabIndex={focusable ? 0 : -1}
        className={className}
        style={{ ...style, width, height }}
      />
      {doc ? createPortal(children(doc), doc.body) : null}
    </>
  );
}
